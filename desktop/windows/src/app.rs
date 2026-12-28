//! Win32 multi-window application controller, event loop, and native bridge router.
//! Mirrors `desktop/macos/Sources/AppDelegate.swift` + `MainWindowController.swift`.
//!
//! IMPORTANT: Win32 APIs (`CreateWindowExW`, `ShowWindow`, `SetWindowPos`, `SendMessageW`,
//! `DestroyWindow`, modal dialogs) synchronously re-enter `main_wnd_proc` on the UI thread.
//! Therefore `APP` (`RefCell<Option<AppController>>`) must NEVER remain borrowed across any
//! Win32, COM, or WebView2 call.

use crate::{
    config::{AppConfig, DEFAULT_WINDOW_HEIGHT_DIP, DEFAULT_WINDOW_WIDTH_DIP, SavedWindowBounds},
    protocol::{self, IncomingMessage, StartupRequest},
    shell_ops,
    single_instance::{self, WINDOW_CLASS_NAME},
    supervisor::{RuntimeState, RuntimeSupervisor},
    titlebar::{self, FullscreenState},
    updater::WindowsUpdater,
    webview::{self, WebViewHost},
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    mem::size_of,
    path::PathBuf,
    sync::{Mutex, OnceLock, mpsc},
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Deferral, ICoreWebView2DownloadStartingEventArgs,
};
use windows::Win32::{
    Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Gdi::{
        CreateSolidBrush, DeleteObject, FillRect, GetMonitorInfoW, HDC, InvalidateRect,
        MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow, UpdateWindow,
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::{
        CS_HREDRAW, CS_VREDRAW, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW,
        GetClientRect, GetMessageW, GetWindowPlacement, GetWindowRect, IDC_ARROW, IsIconic,
        LoadCursorW, LoadIconW, MSG, PostMessageW, PostQuitMessage, RegisterClassExW, SW_MAXIMIZE,
        SW_MINIMIZE, SW_SHOW, SWP_NOACTIVATE, SWP_NOZORDER, SetForegroundWindow, SetWindowPos,
        ShowWindow, TranslateMessage, WINDOWPLACEMENT, WM_ACTIVATE, WM_APP, WM_CLOSE, WM_COPYDATA,
        WM_DESTROY, WM_DPICHANGED, WM_ERASEBKGND, WM_GETMINMAXINFO, WM_NCCALCSIZE, WM_NCHITTEST,
        WM_SIZE, WNDCLASSEXW, WS_CLIPCHILDREN, WS_OVERLAPPEDWINDOW,
    },
};
use windows_core::{PCWSTR, w};

const WM_APP_EVENT: u32 = WM_APP + 1;
const WM_APP_DOWNLOAD: u32 = WM_APP + 2;

// Theme-matched top frame colors blending seamlessly with `.app-header` in `folio.css`.
const LIGHT_FRAME_COLOR: COLORREF = COLORREF(0x00F5_F2EE); // #eef2f5
const DARK_FRAME_COLOR: COLORREF = COLORREF(0x001E_1B18); // #181b1e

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

pub fn queue_deferred_download(
    hwnd: HWND,
    args: ICoreWebView2DownloadStartingEventArgs,
    deferral: ICoreWebView2Deferral,
) {
    PENDING_DOWNLOADS.with(|cell| {
        cell.borrow_mut().push_back((hwnd, args, deferral));
    });
    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_APP_DOWNLOAD, WPARAM(0), LPARAM(0));
    }
}

fn drain_deferred_downloads() {
    loop {
        let next = PENDING_DOWNLOADS.with(|cell| cell.borrow_mut().pop_front());
        let Some((hwnd, args, deferral)) = next else {
            break;
        };
        webview::handle_deferred_download(hwnd, args, deferral);
    }
}

pub fn attach_webview_on_ui_thread(hwnd: isize, host: WebViewHost) {
    enum AttachAction {
        LoadApp {
            wv: WebViewHost,
            url: String,
            port: u16,
            top_inset: i32,
        },
        LoadSplash {
            wv: WebViewHost,
            status_payload: Option<Value>,
            top_inset: i32,
        },
        CloseOrphan(WebViewHost),
    }

    let action = APP.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let Some(app) = borrow.as_mut() else {
            return AttachAction::CloseOrphan(host);
        };
        let Some(rec) = app.windows.get_mut(&hwnd) else {
            return AttachAction::CloseOrphan(host);
        };
        rec.webview = Some(host.clone());
        let top_inset = titlebar::top_resize_inset(rec.hwnd, rec.fullscreen.active);
        if let Some((base_url, port)) = app.runtime_url.clone()
            && rec.awaiting_runtime
        {
            let target = rec.build_reader_url(&base_url);
            rec.awaiting_runtime = false;
            rec.web_app_ready = false;
            AttachAction::LoadApp {
                wv: host,
                url: target,
                port,
                top_inset,
            }
        } else {
            rec.awaiting_runtime = true;
            rec.web_app_ready = false;
            AttachAction::LoadSplash {
                wv: host,
                status_payload: app.last_runtime_payload.clone(),
                top_inset,
            }
        }
    });

    match action {
        AttachAction::LoadApp {
            wv,
            url,
            port,
            top_inset,
        } => {
            wv.resize_to_client(top_inset);
            wv.load_app(&url, port);
        }
        AttachAction::LoadSplash {
            wv,
            status_payload,
            top_inset,
        } => {
            wv.resize_to_client(top_inset);
            wv.load_splash();
            if let Some(payload) = status_payload {
                wv.send_event(protocol::event::RUNTIME_STATUS, payload);
            }
        }
        AttachAction::CloseOrphan(wv) => {
            wv.close();
        }
    }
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
    fn build_reader_url(&self, base_url: &str) -> String {
        let mut target = base_url.to_owned();
        if self.secondary {
            target.push_str("?window=secondary");
        }
        if let Some(route) = &self.route {
            target.push('#');
            target.push_str(route);
        }
        target
    }

    fn window_state_snapshot(&self) -> Option<(WebViewHost, HWND, bool, bool)> {
        self.webview
            .clone()
            .map(|wv| (wv, self.hwnd, self.fullscreen.active, self.focused))
    }

    fn enqueue_or_spawn_pdfs(&mut self, paths: Vec<PathBuf>, open_first: bool) {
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
    windows: HashMap<isize, WindowRecord>,
    window_order: Vec<isize>,
    active_hwnd: Option<isize>,
    runtime_url: Option<(String, u16)>,
    last_runtime_payload: Option<Value>,
}

type PendingDownload = (
    HWND,
    ICoreWebView2DownloadStartingEventArgs,
    ICoreWebView2Deferral,
);

thread_local! {
    static APP: RefCell<Option<AppController>> = const { RefCell::new(None) };
    static EVENT_RX: RefCell<Option<mpsc::Receiver<AppEvent>>> = const { RefCell::new(None) };
    static PENDING_DOWNLOADS: RefCell<VecDeque<PendingDownload>> = const { RefCell::new(VecDeque::new()) };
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
        windows: HashMap::new(),
        window_order: Vec::new(),
        active_hwnd: None,
        runtime_url: None,
        last_runtime_payload: None,
    };

    EVENT_RX.with(|cell| {
        *cell.borrow_mut() = Some(rx);
    });
    APP.with(|cell| {
        *cell.borrow_mut() = Some(controller);
    });

    // Create the primary window immediately so the user sees the instant splash shell.
    let primary_hwnd = create_window(startup.paper_id.clone(), false);
    if !startup.pdf_paths.is_empty() {
        APP.with(|cell| {
            if let Some(app) = cell.borrow_mut().as_mut()
                && let Some(rec) = app.windows.get_mut(&primary_hwnd)
            {
                rec.enqueue_or_spawn_pdfs(startup.pdf_paths, true);
            }
        });
    }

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
    PENDING_DOWNLOADS.with(|cell| {
        cell.borrow_mut().clear();
    });
    APP.with(|cell| {
        cell.borrow_mut().take();
    });
    EVENT_RX.with(|cell| {
        cell.borrow_mut().take();
    });
    updater.launch_pending_installer_on_exit();
    exit_code
}

fn register_window_class(hinstance: HINSTANCE) {
    #[allow(clippy::manual_dangling_ptr)]
    const APP_ICON_RESOURCE: PCWSTR = PCWSTR(1 as *const u16);
    unsafe {
        let bg = CreateSolidBrush(LIGHT_FRAME_COLOR);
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

fn sync_window_state_for(hwnd_id: isize) {
    let snap = APP.with(|cell| {
        cell.try_borrow().ok().and_then(|b| {
            b.as_ref()
                .and_then(|a| a.windows.get(&hwnd_id)?.window_state_snapshot())
        })
    });
    if let Some((wv, hwnd, fullscreen, focused)) = snap {
        wv.send_window_state(fullscreen, focused, titlebar::is_maximized(hwnd));
    }
}

fn send_command_to(hwnd_id: isize, name: &str) {
    let ready_wv = APP.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let app = borrow.as_mut()?;
        let rec = app.windows.get_mut(&hwnd_id)?;
        if !rec.web_app_ready {
            rec.pending_command = Some(name.to_owned());
            return None;
        }
        rec.webview.clone()
    });
    if let Some(wv) = ready_wv {
        wv.send_event(protocol::event::COMMAND, json!({ "name": name }));
    }
}

fn create_window(paper_id: Option<String>, secondary: bool) -> isize {
    let prep = APP.with(|cell| {
        let borrow = cell.borrow();
        let app = borrow.as_ref()?;
        let saved = if !secondary {
            app.config.load_window_bounds()
        } else {
            None
        };
        let initial_port = app
            .runtime_url
            .as_ref()
            .map(|(_, p)| *p)
            .unwrap_or_else(|| app.config.web_port());
        Some((
            app.hinstance,
            app.config.clone(),
            app.active_hwnd,
            saved,
            initial_port,
        ))
    });
    let Some((hinstance, config, active_hwnd, saved, initial_port)) = prep else {
        return 0;
    };

    let (default_w, default_h) =
        titlebar::default_window_size_px(DEFAULT_WINDOW_WIDTH_DIP, DEFAULT_WINDOW_HEIGHT_DIP);
    let (x, y, w, h, start_maximized) = if let Some(b) = saved {
        (b.x, b.y, b.width, b.height, b.maximized)
    } else if let Some(parent_id) = active_hwnd {
        let mut r = RECT::default();
        unsafe {
            let _ = GetWindowRect(HWND(parent_id as *mut _), &mut r);
        }
        let width = (r.right - r.left).max(default_w);
        let height = (r.bottom - r.top).max(default_h);
        (r.left + 28, r.top + 28, width, height, false)
    } else {
        (
            windows::Win32::UI::WindowsAndMessaging::CW_USEDEFAULT,
            windows::Win32::UI::WindowsAndMessaging::CW_USEDEFAULT,
            default_w,
            default_h,
            false,
        )
    };

    // Call Win32 window creation with NO `APP` borrow held so synchronous `WM_NCCALCSIZE`,
    // `WM_GETMINMAXINFO`, `WM_SIZE`, and `WM_ACTIVATE` callbacks can safely read `APP`.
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
            Some(hinstance),
            None,
        )
        .expect("failed to create Folio Win32 window")
    };

    let id = hwnd.0 as isize;
    titlebar::apply_window_chrome(hwnd, false);

    if let Some(bus) = BUS.get() {
        let mut anchor = bus.anchor_hwnd.lock().unwrap();
        if *anchor == 0 {
            *anchor = id;
        }
    }

    APP.with(|cell| {
        if let Some(app) = cell.borrow_mut().as_mut() {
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
            app.windows.insert(id, record);
            app.window_order.push(id);
            app.active_hwnd = Some(id);
        }
    });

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

    WebViewHost::create_async(hwnd, config, initial_port, false);
    id
}

fn drain_events() {
    loop {
        let next = EVENT_RX.with(|cell| {
            cell.try_borrow()
                .ok()
                .and_then(|b| b.as_ref().and_then(|rx| rx.try_recv().ok()))
        });
        let Some(event) = next else {
            break;
        };
        handle_event(event);
    }
}

fn handle_event(event: AppEvent) {
    match event {
        AppEvent::RuntimeChanged(state) => match state {
            RuntimeState::Ready { url, port } => {
                let to_load: Vec<(WebViewHost, String)> = APP.with(|cell| {
                    let mut borrow = cell.borrow_mut();
                    let Some(app) = borrow.as_mut() else {
                        return Vec::new();
                    };
                    app.last_runtime_payload = None;
                    app.runtime_url = Some((url.clone(), port));
                    let mut targets = Vec::new();
                    for rec in app.windows.values_mut() {
                        if rec.awaiting_runtime
                            && let Some(wv) = rec.webview.clone()
                        {
                            let target = rec.build_reader_url(&url);
                            rec.awaiting_runtime = false;
                            rec.web_app_ready = false;
                            targets.push((wv, target));
                        }
                    }
                    targets
                });
                for (wv, target) in to_load {
                    wv.load_app(&target, port);
                }
            }
            other => {
                if let Some(payload) = other.to_status_payload() {
                    let targets: Vec<WebViewHost> = APP.with(|cell| {
                        let mut borrow = cell.borrow_mut();
                        let Some(app) = borrow.as_mut() else {
                            return Vec::new();
                        };
                        app.last_runtime_payload = Some(payload.clone());
                        app.windows
                            .values()
                            .filter(|rec| rec.awaiting_runtime)
                            .filter_map(|rec| rec.webview.clone())
                            .collect()
                    });
                    for wv in targets {
                        wv.send_event(protocol::event::RUNTIME_STATUS, payload.clone());
                    }
                }
            }
        },
        AppEvent::BridgeAction { hwnd, source, msg } => {
            handle_bridge_action(hwnd, &source, msg);
        }
        AppEvent::Shortcut { hwnd, action } => {
            handle_shortcut(hwnd, action);
        }
        AppEvent::NewWindow { paper_id } => {
            create_window(paper_id, true);
        }
        AppEvent::SyncWindowState { hwnd } => {
            sync_window_state_for(hwnd);
        }
        AppEvent::MainFrameFailed { hwnd } => {
            let wv = APP.with(|cell| {
                let mut borrow = cell.borrow_mut();
                let app = borrow.as_mut()?;
                let rec = app.windows.get_mut(&hwnd)?;
                rec.awaiting_runtime = true;
                rec.web_app_ready = false;
                rec.webview.clone()
            });
            if let Some(wv) = wv {
                wv.load_splash();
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
        AppEvent::PdfsEncoded {
            hwnd,
            files,
            oversized,
            open_first,
        } => {
            let target = APP.with(|cell| {
                let borrow = cell.borrow();
                let app = borrow.as_ref()?;
                let rec = app.windows.get(&hwnd)?;
                Some((rec.hwnd, rec.webview.clone()))
            });
            if let Some((win_hwnd, wv_opt)) = target {
                if !files.is_empty()
                    && let Some(wv) = wv_opt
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
                        win_hwnd,
                        "部分 PDF 体积较大",
                        &format!(
                            "以下文件超过 32 MB，请使用 Folio 内的「导入文献」弹窗直接选择以流式上传：\n{list}"
                        ),
                    );
                    send_command_to(hwnd, "open-import");
                }
            }
        }
        AppEvent::UpdateStateChanged(payload) => {
            let targets: Vec<WebViewHost> = APP.with(|cell| {
                let borrow = cell.borrow();
                let Some(app) = borrow.as_ref() else {
                    return Vec::new();
                };
                app.windows
                    .values()
                    .filter(|rec| rec.web_app_ready)
                    .filter_map(|rec| rec.webview.clone())
                    .collect()
            });
            for wv in targets {
                wv.send_event(protocol::event::UPDATES, payload.clone());
            }
        }
        AppEvent::QuitForUpdate => {
            let ids: Vec<isize> = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .map(|a| a.window_order.clone())
                    .unwrap_or_default()
            });
            let mut hwnds = Vec::with_capacity(ids.len());
            for id in ids {
                save_bounds_for_window(id);
                if let Some(h) = get_window_hwnd(id) {
                    hwnds.push(h);
                }
            }
            for hwnd in hwnds {
                unsafe {
                    let _ = DestroyWindow(hwnd);
                }
            }
        }
    }
}

fn get_window_hwnd(hwnd_id: isize) -> Option<HWND> {
    APP.with(|cell| {
        cell.borrow()
            .as_ref()
            .and_then(|a| a.windows.get(&hwnd_id).map(|r| r.hwnd))
    })
}

fn toggle_fullscreen_for(hwnd_id: isize) {
    enum FsAction {
        Enter(HWND),
        Exit(HWND, Option<titlebar::FullscreenSnapshot>),
    }

    let action = APP.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let app = borrow.as_mut()?;
        let rec = app.windows.get_mut(&hwnd_id)?;
        if !rec.fullscreen.active {
            // Mark active before SetWindowPos so WM_NCCALCSIZE sees the target state.
            rec.fullscreen.active = true;
            Some(FsAction::Enter(rec.hwnd))
        } else {
            rec.fullscreen.active = false;
            let saved = rec.fullscreen.saved.take();
            Some(FsAction::Exit(rec.hwnd, saved))
        }
    });

    match action {
        Some(FsAction::Enter(hwnd)) => {
            let snap = titlebar::enter_fullscreen(hwnd);
            APP.with(|cell| {
                if let Some(app) = cell.borrow_mut().as_mut()
                    && let Some(rec) = app.windows.get_mut(&hwnd_id)
                {
                    if snap.is_some() {
                        rec.fullscreen.saved = snap;
                    } else {
                        rec.fullscreen.active = false;
                    }
                }
            });
            sync_window_state_for(hwnd_id);
        }
        Some(FsAction::Exit(hwnd, saved)) => {
            titlebar::exit_fullscreen(hwnd, saved);
            sync_window_state_for(hwnd_id);
        }
        None => {}
    }
}

fn pick_and_deliver_pdfs(hwnd_id: isize) {
    let Some(hwnd) = get_window_hwnd(hwnd_id) else {
        return;
    };
    let chosen = shell_ops::pick_pdf_files(hwnd);
    if !chosen.is_empty() {
        APP.with(|cell| {
            if let Some(app) = cell.borrow_mut().as_mut()
                && let Some(rec) = app.windows.get_mut(&hwnd_id)
            {
                rec.enqueue_or_spawn_pdfs(chosen, true);
            }
        });
    }
}

fn handle_bridge_action(hwnd_id: isize, source: &str, msg: IncomingMessage) {
    if msg.v != 0 && msg.v != protocol::PROTOCOL_VERSION {
        return;
    }
    let port = APP.with(|cell| {
        cell.borrow().as_ref().map(|app| {
            app.runtime_url
                .as_ref()
                .map(|(_, p)| *p)
                .unwrap_or_else(|| app.config.web_port())
        })
    });
    let Some(port) = port else {
        return;
    };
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
            create_window(id, true);
        }
        protocol::action::WINDOW_START_DRAG => {
            if let Some(hwnd) = get_window_hwnd(hwnd_id) {
                titlebar::start_window_drag(hwnd);
            }
        }
        protocol::action::WINDOW_TOGGLE_ZOOM => {
            if let Some(hwnd) = get_window_hwnd(hwnd_id) {
                titlebar::toggle_maximize(hwnd);
                sync_window_state_for(hwnd_id);
            }
        }
        protocol::action::WINDOW_TOGGLE_FULLSCREEN => {
            toggle_fullscreen_for(hwnd_id);
        }
        protocol::action::WINDOW_MINIMIZE => {
            if let Some(hwnd) = get_window_hwnd(hwnd_id) {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_MINIMIZE);
                }
            }
        }
        protocol::action::WINDOW_CLOSE => {
            if let Some(hwnd) = get_window_hwnd(hwnd_id) {
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            }
        }
        protocol::action::WINDOW_SET_THEME => {
            let dark = msg
                .payload
                .get("dark")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let hwnd = APP.with(|cell| {
                let mut borrow = cell.borrow_mut();
                let rec = borrow.as_mut()?.windows.get_mut(&hwnd_id)?;
                rec.dark = dark;
                Some(rec.hwnd)
            });
            if let Some(hwnd) = hwnd {
                titlebar::set_immersive_dark_mode(hwnd, dark);
                unsafe {
                    let _ = InvalidateRect(Some(hwnd), None, true);
                }
            }
        }
        protocol::action::SHELL_OPEN_EXTERNAL => {
            if let Some(url) = msg.payload.get("url").and_then(Value::as_str) {
                shell_ops::open_external_url(url);
            }
        }
        protocol::action::SHELL_OPEN_DATA_DIR => {
            let cfg = APP.with(|cell| cell.borrow().as_ref().map(|a| a.config.clone()));
            if let Some(cfg) = cfg {
                cfg.ensure_data_directories();
                shell_ops::open_path_in_shell(&cfg.home_dir);
            }
        }
        protocol::action::SHELL_OPEN_CONFIG => {
            let cfg = APP.with(|cell| cell.borrow().as_ref().map(|a| a.config.clone()));
            if let Some(cfg) = cfg {
                cfg.ensure_default_env_file();
                shell_ops::open_config_file(&cfg.env_file);
            }
        }
        protocol::action::SHELL_OPEN_LOGS => {
            let cfg = APP.with(|cell| cell.borrow().as_ref().map(|a| a.config.clone()));
            if let Some(cfg) = cfg {
                cfg.ensure_data_directories();
                if cfg.runtime_log.is_file() {
                    shell_ops::reveal_file_in_explorer(&cfg.runtime_log);
                } else {
                    shell_ops::open_path_in_shell(&cfg.logs_dir);
                }
            }
        }
        protocol::action::APP_PICK_PDFS => {
            if !from_local_app {
                return;
            }
            pick_and_deliver_pdfs(hwnd_id);
        }
        protocol::action::RUNTIME_RETRY => {
            let (supervisor, splash_targets) = APP.with(|cell| {
                let mut borrow = cell.borrow_mut();
                let Some(app) = borrow.as_mut() else {
                    return (None, Vec::new());
                };
                app.runtime_url = None;
                let mut targets = Vec::new();
                for rec in app.windows.values_mut() {
                    rec.awaiting_runtime = true;
                    rec.web_app_ready = false;
                    if let Some(wv) = rec.webview.clone() {
                        targets.push(wv);
                    }
                }
                (Some(app.supervisor.clone()), targets)
            });
            for wv in splash_targets {
                wv.load_splash();
            }
            if let Some(sup) = supervisor {
                sup.restart();
            }
        }
        protocol::action::RUNTIME_COPY_COMMAND => {
            if let Some(text) = msg.payload.get("text").and_then(Value::as_str)
                && let Some(hwnd) = get_window_hwnd(hwnd_id)
            {
                shell_ops::copy_text_to_clipboard(hwnd, text);
            }
        }
        protocol::action::APP_READY => {
            sync_window_state_for(hwnd_id);

            enum ReadyOutcome {
                None,
                SplashStatus(WebViewHost, Value),
                AppReady {
                    wv: Option<WebViewHost>,
                    updates_snapshot: Value,
                    pending_command: Option<String>,
                },
            }

            let outcome = APP.with(|cell| {
                let mut borrow = cell.borrow_mut();
                let Some(app) = borrow.as_mut() else {
                    return ReadyOutcome::None;
                };
                let Some(rec) = app.windows.get_mut(&hwnd_id) else {
                    return ReadyOutcome::None;
                };
                if rec.awaiting_runtime
                    && let Some(payload) = app.last_runtime_payload.clone()
                    && let Some(wv) = rec.webview.clone()
                {
                    return ReadyOutcome::SplashStatus(wv, payload);
                }
                if !from_local_app {
                    return ReadyOutcome::None;
                }
                rec.web_app_ready = true;
                let wv = rec.webview.clone();
                let pending_command = rec.pending_command.take();
                if !rec.queued_pdfs.is_empty() {
                    let pending = std::mem::take(&mut rec.queued_pdfs);
                    rec.enqueue_or_spawn_pdfs(pending, true);
                }
                ReadyOutcome::AppReady {
                    wv,
                    updates_snapshot: app.updater.snapshot_json(),
                    pending_command,
                }
            });

            match outcome {
                ReadyOutcome::None => {}
                ReadyOutcome::SplashStatus(wv, payload) => {
                    wv.send_event(protocol::event::RUNTIME_STATUS, payload);
                }
                ReadyOutcome::AppReady {
                    wv,
                    updates_snapshot,
                    pending_command,
                } => {
                    if let Some(wv) = wv {
                        wv.send_event(protocol::event::UPDATES, updates_snapshot);
                        if let Some(cmd) = pending_command {
                            wv.send_event(protocol::event::COMMAND, json!({ "name": cmd }));
                        }
                    }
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
                let updater = APP.with(|cell| cell.borrow().as_ref().map(|a| a.updater.clone()));
                if let Some(updater) = updater {
                    updater.act(command, value);
                }
            }
        }
        _ => {}
    }
}

fn handle_shortcut(hwnd_id: isize, action: ShortcutAction) {
    match action {
        ShortcutAction::NewWindow => {
            create_window(None, true);
        }
        ShortcutAction::ImportPdf => {
            pick_and_deliver_pdfs(hwnd_id);
        }
        ShortcutAction::CloseWindow => {
            if let Some(hwnd) = get_window_hwnd(hwnd_id) {
                unsafe {
                    let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
                }
            }
        }
        ShortcutAction::Reload => {
            let wv = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|a| a.windows.get(&hwnd_id)?.webview.clone())
            });
            if let Some(wv) = wv {
                wv.reload();
            }
        }
        ShortcutAction::GoHome => {
            send_command_to(hwnd_id, "go-home");
        }
        ShortcutAction::ZoomReset => {
            let wv = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|a| a.windows.get(&hwnd_id)?.webview.clone())
            });
            if let Some(wv) = wv {
                wv.adjust_zoom(None);
            }
        }
        ShortcutAction::ZoomIn => {
            let wv = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|a| a.windows.get(&hwnd_id)?.webview.clone())
            });
            if let Some(wv) = wv {
                wv.adjust_zoom(Some(0.1));
            }
        }
        ShortcutAction::ZoomOut => {
            let wv = APP.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|a| a.windows.get(&hwnd_id)?.webview.clone())
            });
            if let Some(wv) = wv {
                wv.adjust_zoom(Some(-0.1));
            }
        }
        ShortcutAction::ToggleFullscreen => {
            toggle_fullscreen_for(hwnd_id);
        }
        ShortcutAction::OpenDataDir => {
            let cfg = APP.with(|cell| cell.borrow().as_ref().map(|a| a.config.clone()));
            if let Some(cfg) = cfg {
                cfg.ensure_data_directories();
                shell_ops::open_path_in_shell(&cfg.home_dir);
            }
        }
        ShortcutAction::OpenLogs => {
            let cfg = APP.with(|cell| cell.borrow().as_ref().map(|a| a.config.clone()));
            if let Some(cfg) = cfg {
                cfg.ensure_data_directories();
                if cfg.runtime_log.is_file() {
                    shell_ops::reveal_file_in_explorer(&cfg.runtime_log);
                } else {
                    shell_ops::open_path_in_shell(&cfg.logs_dir);
                }
            }
        }
        ShortcutAction::TileWindows => {
            tile_windows(hwnd_id);
        }
    }
}

fn tile_windows(front_id: isize) {
    let pair = APP.with(|cell| {
        let borrow = cell.borrow();
        let app = borrow.as_ref()?;
        let other_id = app
            .window_order
            .iter()
            .rev()
            .copied()
            .find(|&id| id != front_id && app.windows.contains_key(&id))?;
        let front = app.windows.get(&front_id)?;
        let other = app.windows.get(&other_id)?;
        if front.fullscreen.active || other.fullscreen.active {
            return None;
        }
        Some((front.hwnd, other.hwnd))
    });
    let Some((front_hwnd, other_hwnd)) = pair else {
        return;
    };

    unsafe {
        let monitor = MonitorFromWindow(front_hwnd, MONITOR_DEFAULTTONEAREST);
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
        let _ = ShowWindow(other_hwnd, SW_SHOW);
        let _ = ShowWindow(front_hwnd, SW_SHOW);
        let _ = SetWindowPos(
            other_hwnd,
            None,
            work.left,
            work.top,
            half_w,
            total_h,
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
        let _ = SetWindowPos(
            front_hwnd,
            None,
            work.left + half_w,
            work.top,
            total_w - half_w,
            total_h,
            SWP_NOZORDER,
        );
        let _ = SetForegroundWindow(front_hwnd);
    }
}

fn handle_forwarded_startup(req: StartupRequest) {
    let nav: Option<(WebViewHost, String)> = APP.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let app = borrow.as_mut()?;
        let target_id = app
            .active_hwnd
            .or_else(|| app.window_order.last().copied())?;
        let rec = app.windows.get_mut(&target_id)?;
        if !req.pdf_paths.is_empty() {
            rec.enqueue_or_spawn_pdfs(req.pdf_paths, true);
        }
        if let Some(pid) = req.paper_id {
            rec.route = Some(format!("read/{pid}"));
            if !rec.awaiting_runtime
                && let Some(wv) = rec.webview.clone()
            {
                let encoded = serde_json::to_string(&pid).unwrap_or_else(|_| "\"\"".into());
                let js = format!(
                    "(()=>{{const id={encoded};if(!id)return;const h='#read/'+encodeURIComponent(id);if(window.location.hash!==h)window.location.hash=h;}})();"
                );
                return Some((wv, js));
            }
        }
        None
    });
    if let Some((wv, js)) = nav {
        wv.eval_js(&js);
    }
}

fn save_bounds_for_window(hwnd_id: isize) {
    let info = APP.with(|cell| {
        let borrow = cell.borrow();
        let app = borrow.as_ref()?;
        let rec = app.windows.get(&hwnd_id)?;
        if rec.secondary || rec.fullscreen.active {
            return None;
        }
        Some((rec.hwnd, app.config.clone()))
    });
    let Some((hwnd, config)) = info else {
        return;
    };

    unsafe {
        if IsIconic(hwnd).as_bool() {
            return;
        }
        let maximized = titlebar::is_maximized(hwnd);
        let rect = if maximized {
            let mut wp = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            if GetWindowPlacement(hwnd, &mut wp).is_ok() {
                Some(wp.rcNormalPosition)
            } else {
                None
            }
        } else {
            let mut r = RECT::default();
            if GetWindowRect(hwnd, &mut r).is_ok() {
                Some(r)
            } else {
                None
            }
        };
        if let Some(rect) = rect {
            let bounds = SavedWindowBounds {
                x: rect.left,
                y: rect.top,
                width: rect.right - rect.left,
                height: rect.bottom - rect.top,
                maximized,
            };
            config.save_window_bounds(&bounds);
        }
    }
}

fn destroy_window_record(hwnd_id: isize) {
    let (webview, should_quit) = APP.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let Some(app) = borrow.as_mut() else {
            return (None, false);
        };
        let webview = app.windows.remove(&hwnd_id).and_then(|r| r.webview);
        app.window_order.retain(|&id| id != hwnd_id);
        if app.active_hwnd == Some(hwnd_id) {
            app.active_hwnd = app.window_order.last().copied();
        }
        if let Some(bus) = BUS.get() {
            let mut anchor = bus.anchor_hwnd.lock().unwrap();
            if *anchor == hwnd_id {
                *anchor = app.window_order.first().copied().unwrap_or(0);
            }
        }
        (webview, app.windows.is_empty())
    });

    if let Some(wv) = webview {
        wv.close();
    }
    if should_quit {
        unsafe {
            PostQuitMessage(0);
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
            drain_events();
            LRESULT(0)
        }
        WM_APP_DOWNLOAD => {
            drain_deferred_downloads();
            LRESULT(0)
        }
        WM_ERASEBKGND => {
            let dark = APP.with(|cell| {
                cell.try_borrow()
                    .ok()
                    .and_then(|b| {
                        b.as_ref()
                            .and_then(|a| a.windows.get(&hwnd_id))
                            .map(|r| r.dark)
                    })
                    .unwrap_or(false)
            });
            let hdc = HDC(wparam.0 as *mut _);
            let mut rect = RECT::default();
            unsafe {
                if GetClientRect(hwnd, &mut rect).is_ok() {
                    let brush = CreateSolidBrush(if dark {
                        DARK_FRAME_COLOR
                    } else {
                        LIGHT_FRAME_COLOR
                    });
                    let _ = FillRect(hdc, &rect, brush);
                    let _ = DeleteObject(brush.into());
                }
            }
            LRESULT(1)
        }
        WM_NCCALCSIZE => {
            let is_fs = APP.with(|cell| {
                cell.try_borrow()
                    .ok()
                    .and_then(|b| {
                        b.as_ref()
                            .and_then(|a| a.windows.get(&hwnd_id))
                            .map(|r| r.fullscreen.active)
                    })
                    .unwrap_or(false)
            });
            if let Some(res) = titlebar::handle_nccalcsize(hwnd, wparam, lparam, is_fs) {
                return res;
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_NCHITTEST => {
            let is_fs = APP.with(|cell| {
                cell.try_borrow()
                    .ok()
                    .and_then(|b| {
                        b.as_ref()
                            .and_then(|a| a.windows.get(&hwnd_id))
                            .map(|r| r.fullscreen.active)
                    })
                    .unwrap_or(false)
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
            let snap = APP.with(|cell| {
                cell.try_borrow().ok().and_then(|b| {
                    b.as_ref()
                        .and_then(|a| a.windows.get(&hwnd_id)?.window_state_snapshot())
                })
            });
            if let Some((wv, win_hwnd, fullscreen, focused)) = snap {
                wv.resize_to_client(titlebar::top_resize_inset(win_hwnd, fullscreen));
                wv.send_window_state(fullscreen, focused, titlebar::is_maximized(win_hwnd));
            }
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
            let snap = APP.with(|cell| {
                let mut borrow = cell.try_borrow_mut().ok()?;
                let app = borrow.as_mut()?;
                if focused {
                    app.active_hwnd = Some(hwnd_id);
                    app.window_order.retain(|&id| id != hwnd_id);
                    app.window_order.push(hwnd_id);
                }
                let rec = app.windows.get_mut(&hwnd_id)?;
                rec.focused = focused;
                rec.window_state_snapshot()
            });
            if let Some((wv, win_hwnd, fullscreen, focused)) = snap {
                wv.send_window_state(fullscreen, focused, titlebar::is_maximized(win_hwnd));
            }
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_COPYDATA => {
            if let Some(req) = single_instance::decode_copydata(lparam) {
                handle_forwarded_startup(req);
                return LRESULT(1);
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            save_bounds_for_window(hwnd_id);
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
        WM_DESTROY => {
            destroy_window_record(hwnd_id);
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}
