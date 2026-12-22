//! Win32 multi-window application controller, event loop, and native bridge router.
//! Mirrors `desktop/macos/Sources/AppDelegate.swift` + `MainWindowController.swift`.

use crate::{
    config::{AppConfig, DEFAULT_WINDOW_HEIGHT_DIP, DEFAULT_WINDOW_WIDTH_DIP, SavedWindowBounds},
    protocol::{self, IncomingMessage, StartupRequest},
    shell_ops,
    single_instance::{self, WINDOW_CLASS_NAME},
    supervisor::{RuntimeState, RuntimeSupervisor},
    titlebar::{self, FullscreenState},
    updater::WindowsUpdater,
    webview::WebViewHost,
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::HashMap,
    mem::size_of,
    path::PathBuf,
    sync::{Mutex, OnceLock, mpsc},
};
use windows::Win32::{
    Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Gdi::{
        CreateSolidBrush, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO,
        MonitorFromWindow, UpdateWindow,
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::{
        CS_HREDRAW, CS_VREDRAW, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW,
        GetMessageW, GetWindowRect, IDC_ARROW, LoadCursorW, LoadIconW, MSG, PostMessageW,
        PostQuitMessage, RegisterClassExW, SW_MAXIMIZE, SW_MINIMIZE, SW_SHOW, SWP_NOACTIVATE,
        SWP_NOZORDER, SetForegroundWindow, SetWindowPos, ShowWindow, TranslateMessage, WM_ACTIVATE,
        WM_APP, WM_CLOSE, WM_COPYDATA, WM_DESTROY, WM_DPICHANGED, WM_GETMINMAXINFO, WM_NCCALCSIZE,
        WM_NCHITTEST, WM_SIZE, WNDCLASSEXW, WS_CLIPCHILDREN, WS_OVERLAPPEDWINDOW,
    },
};
use windows_core::{PCWSTR, w};

const WM_APP_EVENT: u32 = WM_APP + 1;

#[derive(Debug, Clone, Copy)]
pub enum ShortcutAction {
    NewWindow,
    ImportPdf,
    CloseWindow,
    Reload,
    GoHome,
    ZoomReset,
    ZoomIn,
    ZoomOut,
    ToggleFullscreen,
    OpenDataDir,
    OpenLogs,
    TileWindows,
}

pub enum AppEvent {
    RuntimeChanged(RuntimeState),
    BridgeAction {
        hwnd: isize,
        source: String,
        msg: IncomingMessage,
    },
    Shortcut {
        hwnd: isize,
        action: ShortcutAction,
    },
    NewWindow {
        paper_id: Option<String>,
    },
    SyncWindowState {
        hwnd: isize,
    },
    MainFrameFailed {
        hwnd: isize,
    },
    PdfsEncoded {
        hwnd: isize,
        files: Vec<Value>,
        oversized: Vec<String>,
        open_first: bool,
    },
    UpdateStateChanged(Value),
    QuitForUpdate,
}

struct EventBus {
    tx: mpsc::Sender<AppEvent>,
    anchor_hwnd: Mutex<isize>,
}

static BUS: OnceLock<EventBus> = OnceLock::new();

pub fn post_app_event(event: AppEvent) {
    if let Some(bus) = BUS.get() {
        let _ = bus.tx.send(event);
        let target = *bus.anchor_hwnd.lock().unwrap();
        if target != 0 {
            unsafe {
                let _ = PostMessageW(
                    Some(HWND(target as *mut _)),
                    WM_APP_EVENT,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }
}

pub fn attach_webview_on_ui_thread(hwnd: isize, host: WebViewHost) {
    APP.with(|cell| {
        if let Some(app) = cell.borrow_mut().as_mut() {
            app.attach_webview(hwnd, host);
        }
    });
}

struct WindowRecord {
    hwnd: HWND,
    secondary: bool,
    route: Option<String>,
    awaiting_runtime: bool,
    web_app_ready: bool,
    dark: bool,
    focused: bool,
    fullscreen: FullscreenState,
    webview: Option<WebViewHost>,
    queued_pdfs: Vec<PathBuf>,
    pending_command: Option<String>,
}

impl WindowRecord {
    fn sync_window_state(&self) {
        if let Some(wv) = &self.webview {
            wv.send_window_state(
                self.fullscreen.active,
                self.focused,
                titlebar::is_maximized(self.hwnd),
            );
        }
    }

    fn load_reader(&mut self, base_url: &str, port: u16) {
        if !self.awaiting_runtime {
            return;
        }
        let Some(wv) = &self.webview else {
            return;
        };
        let mut target = base_url.to_owned();
        if self.secondary {
            target.push_str("?window=secondary");
        }
        if let Some(route) = &self.route {
            target.push('#');
            target.push_str(route);
        }
        self.awaiting_runtime = false;
        self.web_app_ready = false;
        wv.load_app(&target, port);
    }

    fn wait_for_runtime(&mut self) {
        self.awaiting_runtime = true;
        self.web_app_ready = false;
        if let Some(wv) = &self.webview {
            wv.load_splash();
        }
    }

    fn open_paper(&mut self, paper_id: &str) {
        let target_route = format!("read/{paper_id}");
        self.route = Some(target_route);
        if self.awaiting_runtime {
            return;
        }
        if let Some(wv) = &self.webview {
            let encoded = serde_json::to_string(paper_id).unwrap_or_else(|_| "\"\"".into());
            let js = format!(
                "(()=>{{const id={encoded};if(!id)return;const h='#read/'+encodeURIComponent(id);if(window.location.hash!==h)window.location.hash=h;}})();"
            );
            wv.eval_js(&js);
        }
    }

    fn send_command(&mut self, name: &str) {
        if !self.web_app_ready {
            self.pending_command = Some(name.to_owned());
            return;
        }
        if let Some(wv) = &self.webview {
            wv.send_event(protocol::event::COMMAND, json!({ "name": name }));
        }
    }

    fn enqueue_or_deliver_pdfs(&mut self, paths: Vec<PathBuf>, open_first: bool) {
        if paths.is_empty() {
            return;
        }
        if !self.web_app_ready {
            self.queued_pdfs.extend(paths);
            return;
        }
        let hwnd_id = self.hwnd.0 as isize;
        std::thread::spawn(move || {
            let (files, oversized) = shell_ops::encode_pdfs_for_bridge(&paths);
            post_app_event(AppEvent::PdfsEncoded {
                hwnd: hwnd_id,
                files,
                oversized,
                open_first,
            });
        });
    }
}

struct AppController {
    hinstance: HINSTANCE,
    config: AppConfig,
    supervisor: RuntimeSupervisor,
    updater: WindowsUpdater,
    rx: mpsc::Receiver<AppEvent>,
    windows: HashMap<isize, WindowRecord>,
    window_order: Vec<isize>,
    active_hwnd: Option<isize>,
    runtime_url: Option<(String, u16)>,
    last_runtime_payload: Option<Value>,
}

thread_local! {
    static APP: RefCell<Option<AppController>> = const { RefCell::new(None) };
}

pub fn run(startup: StartupRequest) -> i32 {
    let config = AppConfig::load();
    config.ensure_data_directories();
    let supervisor = RuntimeSupervisor::new(config.clone());
    let updater = WindowsUpdater::new(config.clone());

    let (tx, rx) = mpsc::channel::<AppEvent>();
    let _ = BUS.set(EventBus {
        tx,
        anchor_hwnd: Mutex::new(0),
    });

    supervisor.set_listener(|state| {
        post_app_event(AppEvent::RuntimeChanged(state));
    });

    let hinstance = unsafe {
        GetModuleHandleW(None)
            .map(HINSTANCE::from)
            .unwrap_or_default()
    };

    register_window_class(hinstance);

    let controller = AppController {
        hinstance,
        config,
        supervisor: supervisor.clone(),
        updater: updater.clone(),
        rx,
        windows: HashMap::new(),
        window_order: Vec::new(),
        active_hwnd: None,
        runtime_url: None,
        last_runtime_payload: None,
    };

    APP.with(|cell| {
        *cell.borrow_mut() = Some(controller);
    });

    // Create the primary window immediately so the user sees the instant splash shell.
    APP.with(|cell| {
        if let Some(app) = cell.borrow_mut().as_mut() {
            let hwnd = app.create_window(startup.paper_id.clone(), false);
            if !startup.pdf_paths.is_empty()
                && let Some(rec) = app.windows.get_mut(&hwnd)
            {
                rec.enqueue_or_deliver_pdfs(startup.pdf_paths, true);
            }
        }
    });

    supervisor.start();
    updater.start();

    let mut msg = MSG::default();
    let exit_code = unsafe {
        while GetMessageW(&mut msg, None, 0, 0).into() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        msg.wParam.0 as i32
    };

    updater.shutdown();
    supervisor.stop_if_owned();
    APP.with(|cell| {
        cell.borrow_mut().take();
    });
    updater.launch_pending_installer_on_exit();
    exit_code
}

fn register_window_class(hinstance: HINSTANCE) {
    #[allow(clippy::manual_dangling_ptr)]
    const APP_ICON_RESOURCE: PCWSTR = PCWSTR(1 as *const u16);
    unsafe {
        let bg = CreateSolidBrush(COLORREF(0x00FC_FBF9));
        let icon = LoadIconW(Some(hinstance), APP_ICON_RESOURCE).unwrap_or_default();
        let cursor = LoadCursorW(None, IDC_ARROW).unwrap_or_default();
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(main_wnd_proc),
            hInstance: hinstance,
            hIcon: icon,
            hCursor: cursor,
            hbrBackground: bg,
            lpszClassName: WINDOW_CLASS_NAME,
            ..Default::default()
        };
        RegisterClassExW(&wc);
    }
}

impl AppController {
    fn create_window(&mut self, paper_id: Option<String>, secondary: bool) -> isize {
        let saved = if !secondary {
            self.config.load_window_bounds()
        } else {
            None
        };

        let (x, y, w, h, start_maximized) = if let Some(b) = saved {
            (b.x, b.y, b.width, b.height, b.maximized)
        } else if let Some(parent_id) = self.active_hwnd {
            let mut r = RECT::default();
            unsafe {
                let _ = GetWindowRect(HWND(parent_id as *mut _), &mut r);
            }
            let width = (r.right - r.left).max(DEFAULT_WINDOW_WIDTH_DIP);
            let height = (r.bottom - r.top).max(DEFAULT_WINDOW_HEIGHT_DIP);
            (r.left + 28, r.top + 28, width, height, false)
        } else {
            (
                windows::Win32::UI::WindowsAndMessaging::CW_USEDEFAULT,
                windows::Win32::UI::WindowsAndMessaging::CW_USEDEFAULT,
                DEFAULT_WINDOW_WIDTH_DIP,
                DEFAULT_WINDOW_HEIGHT_DIP,
                false,
            )
        };

        let hwnd = unsafe {
            CreateWindowExW(
                Default::default(),
                WINDOW_CLASS_NAME,
                w!("Folio"),
                WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
                x,
                y,
                w,
                h,
                None,
                None,
                Some(self.hinstance),
                None,
            )
            .expect("failed to create Folio Win32 window")
        };

        let id = hwnd.0 as isize;
        titlebar::apply_window_chrome(hwnd, false);
        unsafe {
            let _ = ShowWindow(
                hwnd,
                if start_maximized {
                    SW_MAXIMIZE
                } else {
                    SW_SHOW
                },
            );
            let _ = UpdateWindow(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }

        if let Some(bus) = BUS.get() {
            let mut anchor = bus.anchor_hwnd.lock().unwrap();
            if *anchor == 0 {
                *anchor = id;
            }
        }

        let initial_port = self
            .runtime_url
            .as_ref()
            .map(|(_, p)| *p)
            .unwrap_or_else(|| self.config.web_port());

        let record = WindowRecord {
            hwnd,
            secondary,
            route: paper_id.map(|p| format!("read/{p}")),
            awaiting_runtime: true,
            web_app_ready: false,
            dark: false,
            focused: true,
            fullscreen: FullscreenState::default(),
            webview: None,
            queued_pdfs: Vec::new(),
            pending_command: None,
        };
        self.windows.insert(id, record);
        self.window_order.push(id);
        self.active_hwnd = Some(id);

        WebViewHost::create_async(hwnd, self.config.clone(), initial_port, false);
        id
    }

    fn drain_events(&mut self) {
        while let Ok(event) = self.rx.try_recv() {
            self.handle_event(event);
        }
    }

    fn attach_webview(&mut self, hwnd: isize, host: WebViewHost) {
        if let Some(rec) = self.windows.get_mut(&hwnd) {
            rec.webview = Some(host);
            if let Some((url, port)) = self.runtime_url.clone() {
                rec.load_reader(&url, port);
            } else {
                rec.wait_for_runtime();
                if let Some(payload) = self.last_runtime_payload.clone()
                    && let Some(wv) = &rec.webview
                {
                    wv.send_event(protocol::event::RUNTIME_STATUS, payload);
                }
            }
        }
    }

    fn handle_event(&mut self, event: AppEvent) {
        match event {
            AppEvent::RuntimeChanged(state) => match state {
                RuntimeState::Ready { url, port } => {
                    self.last_runtime_payload = None;
                    self.runtime_url = Some((url.clone(), port));
                    for rec in self.windows.values_mut() {
                        rec.load_reader(&url, port);
                    }
                }
                other => {
                    if let Some(payload) = other.to_status_payload() {
                        self.last_runtime_payload = Some(payload.clone());
                        for rec in self.windows.values() {
                            if rec.awaiting_runtime
                                && let Some(wv) = &rec.webview
                            {
                                wv.send_event(protocol::event::RUNTIME_STATUS, payload.clone());
                            }
                        }
                    }
                }
            },
            AppEvent::BridgeAction { hwnd, source, msg } => {
                self.handle_bridge_action(hwnd, &source, msg);
            }
            AppEvent::Shortcut { hwnd, action } => {
                self.handle_shortcut(hwnd, action);
            }
            AppEvent::NewWindow { paper_id } => {
                self.create_window(paper_id, true);
            }
            AppEvent::SyncWindowState { hwnd } => {
                if let Some(rec) = self.windows.get(&hwnd) {
                    rec.sync_window_state();
                }
            }
            AppEvent::MainFrameFailed { hwnd } => {
                if let Some(rec) = self.windows.get_mut(&hwnd) {
                    rec.wait_for_runtime();
                    if let Some(wv) = &rec.webview {
                        wv.send_event(
                            protocol::event::RUNTIME_STATUS,
                            json!({
                                "state": "error",
                                "headline": "页面连接中断",
                                "detail": "与本地文献服务的连接已断开，请点击重新连接。",
                                "checks": [],
                                "logs": [],
                                "setupCommand": "",
                            }),
                        );
                    }
                }
            }
            AppEvent::PdfsEncoded {
                hwnd,
                files,
                oversized,
                open_first,
            } => {
                if let Some(rec) = self.windows.get_mut(&hwnd) {
                    if !files.is_empty()
                        && let Some(wv) = &rec.webview
                    {
                        wv.send_event(
                            protocol::event::IMPORT_FILES,
                            json!({
                                "files": files,
                                "openFirst": open_first,
                            }),
                        );
                    }
                    if !oversized.is_empty() {
                        let list = oversized.join("、");
                        shell_ops::show_info_box(
                            rec.hwnd,
                            "部分 PDF 体积较大",
                            &format!(
                                "以下文件超过 32 MB，请使用 Folio 内的「导入文献」弹窗直接选择以流式上传：\n{list}"
                            ),
                        );
                        rec.send_command("open-import");
                    }
                }
            }
            AppEvent::UpdateStateChanged(payload) => {
                for rec in self.windows.values() {
                    if rec.web_app_ready
                        && let Some(wv) = &rec.webview
                    {
                        wv.send_event(protocol::event::UPDATES, payload.clone());
                    }
                }
            }
            AppEvent::QuitForUpdate => {
                let ids: Vec<isize> = self.window_order.clone();
                for id in ids {
                    self.on_window_close(id);
                    if let Some(rec) = self.windows.get(&id) {
                        unsafe {
                            let _ = DestroyWindow(rec.hwnd);
                        }
                    }
                }
            }
        }
    }

    fn handle_bridge_action(&mut self, hwnd_id: isize, source: &str, msg: IncomingMessage) {
        if msg.v != 0 && msg.v != protocol::PROTOCOL_VERSION {
            return;
        }
        let port = self
            .runtime_url
            .as_ref()
            .map(|(_, p)| *p)
            .unwrap_or_else(|| self.config.web_port());
        let from_local_app = protocol::is_same_local_origin(source, port);
        let from_splash = protocol::is_splash_origin(source);
        if !from_local_app && !from_splash {
            return;
        }

        match msg.action.as_str() {
            protocol::action::WINDOW_NEW => {
                if !from_local_app {
                    return;
                }
                let id = msg
                    .payload
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if let Some(ref pid) = id
                    && !protocol::is_valid_paper_id(pid)
                {
                    return;
                }
                self.create_window(id, true);
            }
            protocol::action::WINDOW_START_DRAG => {
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    titlebar::start_window_drag(rec.hwnd);
                }
            }
            protocol::action::WINDOW_TOGGLE_ZOOM => {
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    titlebar::toggle_maximize(rec.hwnd);
                    rec.sync_window_state();
                }
            }
            protocol::action::WINDOW_TOGGLE_FULLSCREEN => {
                if let Some(rec) = self.windows.get_mut(&hwnd_id) {
                    rec.fullscreen.toggle(rec.hwnd);
                    rec.sync_window_state();
                }
            }
            protocol::action::WINDOW_MINIMIZE => {
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    unsafe {
                        let _ = ShowWindow(rec.hwnd, SW_MINIMIZE);
                    }
                }
            }
            protocol::action::WINDOW_CLOSE => {
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    unsafe {
                        let _ = PostMessageW(Some(rec.hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                    }
                }
            }
            protocol::action::WINDOW_SET_THEME => {
                let dark = msg
                    .payload
                    .get("dark")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if let Some(rec) = self.windows.get_mut(&hwnd_id) {
                    rec.dark = dark;
                    titlebar::set_immersive_dark_mode(rec.hwnd, dark);
                }
            }
            protocol::action::SHELL_OPEN_EXTERNAL => {
                if let Some(url) = msg.payload.get("url").and_then(Value::as_str) {
                    shell_ops::open_external_url(url);
                }
            }
            protocol::action::SHELL_OPEN_DATA_DIR => {
                self.config.ensure_data_directories();
                shell_ops::open_path_in_shell(&self.config.home_dir);
            }
            protocol::action::SHELL_OPEN_CONFIG => {
                self.config.ensure_default_env_file();
                shell_ops::open_config_file(&self.config.env_file);
            }
            protocol::action::SHELL_OPEN_LOGS => {
                self.config.ensure_data_directories();
                if self.config.runtime_log.is_file() {
                    shell_ops::reveal_file_in_explorer(&self.config.runtime_log);
                } else {
                    shell_ops::open_path_in_shell(&self.config.logs_dir);
                }
            }
            protocol::action::APP_PICK_PDFS => {
                if !from_local_app {
                    return;
                }
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    let chosen = shell_ops::pick_pdf_files(rec.hwnd);
                    if !chosen.is_empty()
                        && let Some(rec_mut) = self.windows.get_mut(&hwnd_id)
                    {
                        rec_mut.enqueue_or_deliver_pdfs(chosen, true);
                    }
                }
            }
            protocol::action::RUNTIME_RETRY => {
                self.runtime_url = None;
                for rec in self.windows.values_mut() {
                    rec.wait_for_runtime();
                }
                self.supervisor.restart();
            }
            protocol::action::RUNTIME_COPY_COMMAND => {
                if let Some(text) = msg.payload.get("text").and_then(Value::as_str)
                    && let Some(rec) = self.windows.get(&hwnd_id)
                {
                    shell_ops::copy_text_to_clipboard(rec.hwnd, text);
                }
            }
            protocol::action::APP_READY => {
                if let Some(rec) = self.windows.get_mut(&hwnd_id) {
                    rec.sync_window_state();
                    if rec.awaiting_runtime
                        && let Some(payload) = self.last_runtime_payload.clone()
                        && let Some(wv) = &rec.webview
                    {
                        wv.send_event(protocol::event::RUNTIME_STATUS, payload);
                        return;
                    }
                    if !from_local_app {
                        return;
                    }
                    rec.web_app_ready = true;
                    if let Some(wv) = &rec.webview {
                        wv.send_event(protocol::event::UPDATES, self.updater.snapshot_json());
                    }
                    if let Some(cmd) = rec.pending_command.take() {
                        rec.send_command(&cmd);
                    }
                    if !rec.queued_pdfs.is_empty() {
                        let pending = std::mem::take(&mut rec.queued_pdfs);
                        rec.enqueue_or_deliver_pdfs(pending, true);
                    }
                }
            }
            protocol::action::APP_UPDATE => {
                if !from_local_app {
                    return;
                }
                if let Some(command) = msg.payload.get("command").and_then(Value::as_str) {
                    let value = msg
                        .payload
                        .get("value")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    self.updater.act(command, value);
                }
            }
            _ => {}
        }
    }

    fn handle_shortcut(&mut self, hwnd_id: isize, action: ShortcutAction) {
        match action {
            ShortcutAction::NewWindow => {
                self.create_window(None, true);
            }
            ShortcutAction::ImportPdf => {
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    let chosen = shell_ops::pick_pdf_files(rec.hwnd);
                    if !chosen.is_empty()
                        && let Some(rec_mut) = self.windows.get_mut(&hwnd_id)
                    {
                        rec_mut.enqueue_or_deliver_pdfs(chosen, true);
                    }
                }
            }
            ShortcutAction::CloseWindow => {
                if let Some(rec) = self.windows.get(&hwnd_id) {
                    unsafe {
                        let _ = PostMessageW(Some(rec.hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                    }
                }
            }
            ShortcutAction::Reload => {
                if let Some(rec) = self.windows.get(&hwnd_id)
                    && let Some(wv) = &rec.webview
                {
                    wv.reload();
                }
            }
            ShortcutAction::GoHome => {
                if let Some(rec) = self.windows.get_mut(&hwnd_id) {
                    rec.send_command("go-home");
                }
            }
            ShortcutAction::ZoomReset => {
                if let Some(rec) = self.windows.get(&hwnd_id)
                    && let Some(wv) = &rec.webview
                {
                    wv.adjust_zoom(None);
                }
            }
            ShortcutAction::ZoomIn => {
                if let Some(rec) = self.windows.get(&hwnd_id)
                    && let Some(wv) = &rec.webview
                {
                    wv.adjust_zoom(Some(0.1));
                }
            }
            ShortcutAction::ZoomOut => {
                if let Some(rec) = self.windows.get(&hwnd_id)
                    && let Some(wv) = &rec.webview
                {
                    wv.adjust_zoom(Some(-0.1));
                }
            }
            ShortcutAction::ToggleFullscreen => {
                if let Some(rec) = self.windows.get_mut(&hwnd_id) {
                    rec.fullscreen.toggle(rec.hwnd);
                    rec.sync_window_state();
                }
            }
            ShortcutAction::OpenDataDir => {
                self.config.ensure_data_directories();
                shell_ops::open_path_in_shell(&self.config.home_dir);
            }
            ShortcutAction::OpenLogs => {
                self.config.ensure_data_directories();
                if self.config.runtime_log.is_file() {
                    shell_ops::reveal_file_in_explorer(&self.config.runtime_log);
                } else {
                    shell_ops::open_path_in_shell(&self.config.logs_dir);
                }
            }
            ShortcutAction::TileWindows => {
                self.tile_windows(hwnd_id);
            }
        }
    }

    fn tile_windows(&self, front_id: isize) {
        let Some(other_id) = self
            .window_order
            .iter()
            .rev()
            .copied()
            .find(|&id| id != front_id && self.windows.contains_key(&id))
        else {
            return;
        };
        let (Some(front), Some(other)) = (self.windows.get(&front_id), self.windows.get(&other_id))
        else {
            return;
        };
        if front.fullscreen.active || other.fullscreen.active {
            return;
        }
        unsafe {
            let monitor = MonitorFromWindow(front.hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return;
            }
            let work = info.rcWork;
            let total_w = work.right - work.left;
            let total_h = work.bottom - work.top;
            let half_w = total_w / 2;
            let _ = ShowWindow(other.hwnd, SW_SHOW);
            let _ = ShowWindow(front.hwnd, SW_SHOW);
            let _ = SetWindowPos(
                other.hwnd,
                None,
                work.left,
                work.top,
                half_w,
                total_h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
            let _ = SetWindowPos(
                front.hwnd,
                None,
                work.left + half_w,
                work.top,
                total_w - half_w,
                total_h,
                SWP_NOZORDER,
            );
            let _ = SetForegroundWindow(front.hwnd);
        }
    }

    fn handle_forwarded_startup(&mut self, req: StartupRequest) {
        let target_id = self
            .active_hwnd
            .or_else(|| self.window_order.last().copied());
        let Some(hwnd_id) = target_id else {
            return;
        };
        if let Some(rec) = self.windows.get_mut(&hwnd_id) {
            if let Some(pid) = req.paper_id {
                rec.open_paper(&pid);
            }
            if !req.pdf_paths.is_empty() {
                rec.enqueue_or_deliver_pdfs(req.pdf_paths, true);
            }
        }
    }

    fn on_window_close(&mut self, hwnd_id: isize) {
        if let Some(rec) = self.windows.get(&hwnd_id)
            && !rec.secondary
            && !rec.fullscreen.active
        {
            let mut rect = RECT::default();
            unsafe {
                if GetWindowRect(rec.hwnd, &mut rect).is_ok() {
                    let bounds = SavedWindowBounds {
                        x: rect.left,
                        y: rect.top,
                        width: rect.right - rect.left,
                        height: rect.bottom - rect.top,
                        maximized: titlebar::is_maximized(rec.hwnd),
                    };
                    self.config.save_window_bounds(&bounds);
                }
            }
        }
    }

    fn on_window_destroy(&mut self, hwnd_id: isize) {
        if let Some(rec) = self.windows.remove(&hwnd_id)
            && let Some(wv) = rec.webview
        {
            wv.close();
        }
        self.window_order.retain(|&id| id != hwnd_id);
        if self.active_hwnd == Some(hwnd_id) {
            self.active_hwnd = self.window_order.last().copied();
        }
        if let Some(bus) = BUS.get() {
            let mut anchor = bus.anchor_hwnd.lock().unwrap();
            if *anchor == hwnd_id {
                *anchor = self.window_order.first().copied().unwrap_or(0);
            }
        }
        if self.windows.is_empty() {
            unsafe {
                PostQuitMessage(0);
            }
        }
    }
}

unsafe extern "system" fn main_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let hwnd_id = hwnd.0 as isize;
    match msg {
        WM_APP_EVENT => {
            APP.with(|cell| {
                if let Some(app) = cell.borrow_mut().as_mut() {
                    app.drain_events();
                }
            });
            LRESULT(0)
        }
        WM_NCCALCSIZE => {
            let is_fs = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|a| a.windows.get(&hwnd_id))
                    .is_some_and(|r| r.fullscreen.active)
            });
            if let Some(res) = titlebar::handle_nccalcsize(hwnd, wparam, lparam, is_fs) {
                return res;
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_NCHITTEST => {
            let is_fs = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|a| a.windows.get(&hwnd_id))
                    .is_some_and(|r| r.fullscreen.active)
            });
            if let Some(res) = titlebar::handle_nchittest(hwnd, lparam, is_fs) {
                return res;
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_GETMINMAXINFO => {
            titlebar::handle_getminmaxinfo(hwnd, lparam);
            LRESULT(0)
        }
        WM_SIZE => {
            APP.with(|cell| {
                if let Some(app) = cell.borrow().as_ref()
                    && let Some(rec) = app.windows.get(&hwnd_id)
                {
                    if let Some(wv) = &rec.webview {
                        wv.resize_to_client();
                    }
                    rec.sync_window_state();
                }
            });
            LRESULT(0)
        }
        WM_DPICHANGED => {
            let suggested = lparam.0 as *const RECT;
            if !suggested.is_null() {
                unsafe {
                    let r = &*suggested;
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
            }
            LRESULT(0)
        }
        WM_ACTIVATE => {
            let focused = (wparam.0 & 0xFFFF) != 0;
            APP.with(|cell| {
                if let Some(app) = cell.borrow_mut().as_mut() {
                    if focused {
                        app.active_hwnd = Some(hwnd_id);
                        app.window_order.retain(|&id| id != hwnd_id);
                        app.window_order.push(hwnd_id);
                    }
                    if let Some(rec) = app.windows.get_mut(&hwnd_id) {
                        rec.focused = focused;
                        rec.sync_window_state();
                    }
                }
            });
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_COPYDATA => {
            if let Some(req) = single_instance::decode_copydata(lparam) {
                APP.with(|cell| {
                    if let Some(app) = cell.borrow_mut().as_mut() {
                        app.handle_forwarded_startup(req);
                    }
                });
                return LRESULT(1);
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            APP.with(|cell| {
                if let Some(app) = cell.borrow_mut().as_mut() {
                    app.on_window_close(hwnd_id);
                }
            });
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_DESTROY => {
            APP.with(|cell| {
                if let Some(app) = cell.borrow_mut().as_mut() {
                    app.on_window_destroy(hwnd_id);
                }
            });
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}
