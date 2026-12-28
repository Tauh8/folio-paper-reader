//! Microsoft Edge WebView2 host: virtual splash mapping, navigation & download policies,
//! native keyboard accelerators, and bidirectional JSON message bridge.

use crate::{
    app::{
        AppEvent, ShortcutAction, attach_webview_on_ui_thread, post_app_event,
        queue_deferred_download,
    },
    config::AppConfig,
    protocol::{self, IncomingMessage},
    shell_ops, titlebar,
};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicU16, Ordering},
    },
};
use webview2_com::{
    AcceleratorKeyPressedEventHandler, CreateCoreWebView2ControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, DocumentTitleChangedEventHandler,
    DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW,
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
        CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2, ICoreWebView2_3, ICoreWebView2_4,
        ICoreWebView2Controller, ICoreWebView2Deferral, ICoreWebView2DownloadStartingEventArgs,
        ICoreWebView2Environment,
    },
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, StateChangedEventHandler, WebMessageReceivedEventHandler,
};
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::{
        Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT},
        WindowsAndMessaging::{GetClientRect, SetWindowTextW},
    },
};
use windows_core::{Interface, PCWSTR, PWSTR};

const WEBVIEW2_DOWNLOAD_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

#[derive(Clone)]
pub struct WebViewHost {
    hwnd: HWND,
    controller: ICoreWebView2Controller,
    webview: ICoreWebView2,
    active_port: Arc<AtomicU16>,
    showing_splash: Rc<Cell<bool>>,
    zoom_factor: Rc<Cell<f64>>,
}

impl WebViewHost {
    /// Asynchronously initializes WebView2 for `hwnd` and attaches it on the UI thread
    /// once mounted.
    pub fn create_async(hwnd: HWND, config: AppConfig, initial_port: u16, dark: bool) {
        let user_data_wide = shell_ops::to_wide(&config.webview_data_dir.to_string_lossy());
        let splash_dir = config.splash_dir();
        let active_port = Arc::new(AtomicU16::new(initial_port));

        let env_handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(
            move |result, env_opt| {
                if let Err(err) = result {
                    notify_missing_webview2(hwnd, &format!("{err:?}"));
                    return Ok(());
                }
                let Some(env): Option<ICoreWebView2Environment> = env_opt else {
                    notify_missing_webview2(hwnd, "WebView2 environment unavailable");
                    return Ok(());
                };

                let splash_dir_inner = splash_dir.clone();
                let active_port_inner = active_port.clone();
                let ctrl_handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                    move |ctrl_res, ctrl_opt| {
                        let Ok(()) = ctrl_res else {
                            return Ok(());
                        };
                        let Some(controller) = ctrl_opt else {
                            return Ok(());
                        };
                        let Ok(webview) = (unsafe { controller.CoreWebView2() }) else {
                            return Ok(());
                        };

                        let showing_splash = Rc::new(Cell::new(true));
                        setup_webview(
                            hwnd,
                            &controller,
                            &webview,
                            &splash_dir_inner,
                            &active_port_inner,
                            &showing_splash,
                            dark,
                        );

                        let host = WebViewHost {
                            hwnd,
                            controller,
                            webview,
                            active_port: active_port_inner,
                            showing_splash,
                            zoom_factor: Rc::new(Cell::new(1.0)),
                        };
                        attach_webview_on_ui_thread(hwnd.0 as isize, host);
                        Ok(())
                    },
                ));

                unsafe {
                    let _ = env.CreateCoreWebView2Controller(hwnd, &ctrl_handler);
                }
                Ok(())
            },
        ));

        unsafe {
            let hr = CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                PCWSTR(user_data_wide.as_ptr()),
                None,
                &env_handler,
            );
            if let Err(err) = hr {
                notify_missing_webview2(hwnd, &format!("{err:?}"));
            }
        }
    }

    pub fn resize_to_client(&self, top_inset: i32) {
        let mut rect = RECT::default();
        unsafe {
            if GetClientRect(self.hwnd, &mut rect).is_ok() {
                rect.top = rect.top.saturating_add(top_inset).min(rect.bottom);
                let _ = self.controller.SetBounds(rect);
            }
        }
    }

    pub fn load_splash(&self) {
        self.showing_splash.set(true);
        let url = format!("https://{}/index.html", protocol::VIRTUAL_SPLASH_HOST);
        self.navigate(&url);
    }

    pub fn load_app(&self, url: &str, port: u16) {
        self.active_port.store(port, Ordering::SeqCst);
        self.showing_splash.set(false);
        self.navigate(url);
    }

    pub fn navigate(&self, url: &str) {
        let wide = shell_ops::to_wide(url);
        unsafe {
            let _ = self.webview.Navigate(PCWSTR(wide.as_ptr()));
        }
    }

    pub fn reload(&self) {
        unsafe {
            let _ = self.webview.Reload();
        }
    }

    pub fn adjust_zoom(&self, delta: Option<f64>) {
        let next = match delta {
            Some(d) => (self.zoom_factor.get() + d).clamp(0.7, 1.8),
            None => 1.0,
        };
        self.zoom_factor.set(next);
        unsafe {
            let _ = self.controller.SetZoomFactor(next);
        }
    }

    pub fn eval_js(&self, script: &str) {
        let wide = shell_ops::to_wide(script);
        unsafe {
            let _ = self.webview.ExecuteScript(PCWSTR(wide.as_ptr()), None);
        }
    }

    pub fn send_event(&self, event_name: &str, payload: Value) {
        let script = protocol::envelope_script(event_name, payload);
        self.eval_js(&script);
    }

    pub fn send_window_state(&self, fullscreen: bool, focused: bool, maximized: bool) {
        self.send_event(
            protocol::event::WINDOW_STATE,
            json!({
                "platform": protocol::PLATFORM_NAME,
                "fullscreen": fullscreen,
                "focused": focused,
                "maximized": maximized,
                "appVersion": protocol::APP_VERSION,
            }),
        );
        let fs = if fullscreen { "true" } else { "false" };
        let foc = if focused { "true" } else { "false" };
        let max = if maximized { "true" } else { "false" };
        let js = format!(
            "(function(){{var r=document.documentElement;if(!r)return;r.dataset.desktopPlatform=\"{}\";r.dataset.desktopFullscreen=\"{fs}\";r.dataset.desktopFocused=\"{foc}\";r.dataset.desktopMaximized=\"{max}\";}})();",
            protocol::PLATFORM_NAME
        );
        self.eval_js(&js);
    }

    pub fn close(&self) {
        unsafe {
            let _ = self.controller.Close();
        }
    }
}

/// Runs the native Save-As file dialog outside the WebView2 `DownloadStarting` COM callback
/// using the previously acquired deferral, avoiding nested-message-loop COM re-entrancy.
pub fn handle_deferred_download(
    hwnd: HWND,
    args: ICoreWebView2DownloadStartingEventArgs,
    deferral: ICoreWebView2Deferral,
) {
    unsafe {
        let mut default_raw = PWSTR::null();
        let _ = args.ResultFilePath(&mut default_raw);
        let suggested = shell_ops::from_pwstr(default_raw)
            .and_then(|p| {
                PathBuf::from(p)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
            })
            .unwrap_or_else(|| "paper.pdf".into());
        if !default_raw.is_null() {
            windows::Win32::System::Com::CoTaskMemFree(Some(default_raw.0.cast()));
        }

        let _ = args.SetHandled(true);
        if let Some(dest) = shell_ops::pick_save_pdf_path(hwnd, &suggested) {
            let dest_wide = shell_ops::to_wide(&dest.to_string_lossy());
            let _ = args.SetResultFilePath(PCWSTR(dest_wide.as_ptr()));

            if let Ok(op) = args.DownloadOperation() {
                let reveal_dest = dest.clone();
                let mut st_token = 0i64;
                let st_handler = StateChangedEventHandler::create(Box::new(move |op_opt, _| {
                    if let Some(op) = op_opt {
                        let mut state = Default::default();
                        if op.State(&mut state).is_ok()
                            && state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED
                        {
                            shell_ops::reveal_file_in_explorer(&reveal_dest);
                        }
                    }
                    Ok(())
                }));
                let _ = op.add_StateChanged(&st_handler, &mut st_token);
            }
        } else {
            let _ = args.SetCancel(true);
        }

        let _ = deferral.Complete();
    }
}

fn setup_webview(
    hwnd: HWND,
    controller: &ICoreWebView2Controller,
    webview: &ICoreWebView2,
    splash_dir: &Path,
    active_port: &Arc<AtomicU16>,
    showing_splash: &Rc<Cell<bool>>,
    dark: bool,
) {
    unsafe {
        let mut rect = RECT::default();
        if GetClientRect(hwnd, &mut rect).is_ok() {
            let inset = titlebar::top_resize_inset(hwnd, false);
            rect.top = rect.top.saturating_add(inset).min(rect.bottom);
            let _ = controller.SetBounds(rect);
        }
        let _ = controller.SetIsVisible(true);

        if let Ok(settings) = webview.Settings() {
            let _ = settings.SetIsStatusBarEnabled(false);
            let _ = settings.SetAreDefaultContextMenusEnabled(true);
            let _ = settings.SetAreDevToolsEnabled(cfg!(debug_assertions));
            let _ = settings.SetIsBuiltInErrorPageEnabled(false);
            let _ = settings.SetIsZoomControlEnabled(true);
        }

        // Map `https://app.folio.local/` directly to the local splash directory.
        if let Ok(wv3) = webview.cast::<ICoreWebView2_3>() {
            let host_wide = shell_ops::to_wide(protocol::VIRTUAL_SPLASH_HOST);
            let dir_wide = shell_ops::to_wide(&splash_dir.to_string_lossy());
            let _ = wv3.SetVirtualHostNameToFolderMapping(
                PCWSTR(host_wide.as_ptr()),
                PCWSTR(dir_wide.as_ptr()),
                COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW,
            );
        }

        // Inject platform metadata before first paint to eliminate titlebar layout shift.
        let boot = protocol::bootstrap_script(titlebar::is_maximized(hwnd), dark);
        let boot_wide = shell_ops::to_wide(&boot);
        let _ = webview.AddScriptToExecuteOnDocumentCreated(PCWSTR(boot_wide.as_ptr()), None);

        // 1. Web -> Native JSON bridge
        let mut token = 0i64;
        let hwnd_id = hwnd.0 as isize;
        let msg_handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args_opt| {
            let Some(args) = args_opt else {
                return Ok(());
            };
            let mut source_raw = PWSTR::null();
            let _ = args.Source(&mut source_raw);
            let source = shell_ops::from_pwstr(source_raw).unwrap_or_default();
            if !source_raw.is_null() {
                windows::Win32::System::Com::CoTaskMemFree(Some(source_raw.0.cast()));
            }

            let mut json_raw = PWSTR::null();
            let ok = args.WebMessageAsJson(&mut json_raw).is_ok();
            let raw_json = if ok {
                shell_ops::from_pwstr(json_raw)
            } else {
                None
            };
            if !json_raw.is_null() {
                windows::Win32::System::Com::CoTaskMemFree(Some(json_raw.0.cast()));
            }
            if let Some(raw) = raw_json
                && let Ok(msg) = serde_json::from_str::<IncomingMessage>(&raw)
            {
                post_app_event(AppEvent::BridgeAction {
                    hwnd: hwnd_id,
                    source,
                    msg,
                });
            }
            Ok(())
        }));
        let _ = webview.add_WebMessageReceived(&msg_handler, &mut token);

        // 2. Navigation policy: keep local app inside WebView2, send external links to default browser.
        let nav_port = active_port.clone();
        let nav_handler = NavigationStartingEventHandler::create(Box::new(move |_, args_opt| {
            let Some(args) = args_opt else {
                return Ok(());
            };
            let mut uri_raw = PWSTR::null();
            if args.Uri(&mut uri_raw).is_err() {
                return Ok(());
            }
            let uri = shell_ops::from_pwstr(uri_raw).unwrap_or_default();
            if !uri_raw.is_null() {
                windows::Win32::System::Com::CoTaskMemFree(Some(uri_raw.0.cast()));
            }

            let port = nav_port.load(Ordering::SeqCst);
            let allowed = protocol::is_splash_origin(&uri)
                || protocol::is_same_local_origin(&uri, port)
                || uri.starts_with("about:")
                || uri.starts_with("blob:")
                || uri.starts_with("data:");

            if !allowed {
                let _ = args.SetCancel(true);
                if protocol::is_allowed_external_url(&uri) {
                    shell_ops::open_external_url(&uri);
                }
            }
            Ok(())
        }));
        let _ = webview.add_NavigationStarting(&nav_handler, &mut token);

        // 3. NewWindowRequested: open external links in default browser, or spawn secondary Folio window.
        let popup_port = active_port.clone();
        let popup_handler = NewWindowRequestedEventHandler::create(Box::new(move |_, args_opt| {
            let Some(args) = args_opt else {
                return Ok(());
            };
            let mut uri_raw = PWSTR::null();
            if args.Uri(&mut uri_raw).is_err() {
                return Ok(());
            }
            let uri = shell_ops::from_pwstr(uri_raw).unwrap_or_default();
            if !uri_raw.is_null() {
                windows::Win32::System::Com::CoTaskMemFree(Some(uri_raw.0.cast()));
            }

            let port = popup_port.load(Ordering::SeqCst);
            if protocol::is_same_local_origin(&uri, port) {
                let _ = args.SetHandled(true);
                let paper_id = url::Url::parse(&uri)
                    .ok()
                    .and_then(|u| {
                        u.fragment()
                            .and_then(|f| f.strip_prefix("read/"))
                            .map(str::to_owned)
                    })
                    .filter(|id| protocol::is_valid_paper_id(id));
                post_app_event(AppEvent::NewWindow { paper_id });
            } else if protocol::is_allowed_external_url(&uri) {
                let _ = args.SetHandled(true);
                shell_ops::open_external_url(&uri);
            }
            Ok(())
        }));
        let _ = webview.add_NewWindowRequested(&popup_handler, &mut token);

        // 4. Document title synchronization
        let title_handler = DocumentTitleChangedEventHandler::create(Box::new(move |wv_opt, _| {
            if let Some(wv) = wv_opt {
                let mut raw = PWSTR::null();
                if wv.DocumentTitle(&mut raw).is_ok() {
                    if let Some(title) = shell_ops::from_pwstr(raw)
                        && !title.is_empty()
                    {
                        let wide = shell_ops::to_wide(&title);
                        let _ = SetWindowTextW(hwnd, PCWSTR(wide.as_ptr()));
                    }
                    if !raw.is_null() {
                        windows::Win32::System::Com::CoTaskMemFree(Some(raw.0.cast()));
                    }
                }
            }
            Ok(())
        }));
        let _ = webview.add_DocumentTitleChanged(&title_handler, &mut token);

        // 5. Navigation completion & main-frame failure recovery
        let splash_flag = showing_splash.clone();
        let nav_done_handler =
            NavigationCompletedEventHandler::create(Box::new(move |_, args_opt| {
                let Some(args) = args_opt else {
                    return Ok(());
                };
                let mut success = windows_core::BOOL::from(false);
                let _ = args.IsSuccess(&mut success);
                if success.as_bool() {
                    post_app_event(AppEvent::SyncWindowState { hwnd: hwnd_id });
                } else if !splash_flag.get() {
                    post_app_event(AppEvent::MainFrameFailed { hwnd: hwnd_id });
                }
                Ok(())
            }));
        let _ = webview.add_NavigationCompleted(&nav_done_handler, &mut token);

        // 6. Native Save-As download dialog via GetDeferral() to avoid modal loops inside COM callbacks.
        if let Ok(wv4) = webview.cast::<ICoreWebView2_4>() {
            let dl_handler = DownloadStartingEventHandler::create(Box::new(move |_, args_opt| {
                let Some(args) = args_opt else {
                    return Ok(());
                };
                if let Ok(deferral) = args.GetDeferral() {
                    queue_deferred_download(hwnd, args, deferral);
                } else {
                    let _ = args.SetCancel(true);
                }
                Ok(())
            }));
            let _ = wv4.add_DownloadStarting(&dl_handler, &mut token);
        }

        // 7. Native desktop keyboard accelerators mirroring macOS MenuBuilder.swift
        let accel_handler =
            AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args_opt| {
                let Some(args) = args_opt else {
                    return Ok(());
                };
                let mut kind = Default::default();
                if args.KeyEventKind(&mut kind).is_err()
                    || (kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN)
                {
                    return Ok(());
                }
                let mut vk = 0u32;
                if args.VirtualKey(&mut vk).is_err() {
                    return Ok(());
                }
                let ctrl = (GetKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0;
                let shift = (GetKeyState(VK_SHIFT.0 as i32) as u16 & 0x8000) != 0;
                let alt = (GetKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0;

                if let Some(shortcut) = match_shortcut(vk, ctrl, shift, alt) {
                    let _ = args.SetHandled(true);
                    post_app_event(AppEvent::Shortcut {
                        hwnd: hwnd_id,
                        action: shortcut,
                    });
                }
                Ok(())
            }));
        let _ = controller.add_AcceleratorKeyPressed(&accel_handler, &mut token);
    }
}

fn match_shortcut(vk: u32, ctrl: bool, shift: bool, alt: bool) -> Option<ShortcutAction> {
    if alt {
        return None;
    }
    if !ctrl && !shift && vk == 0x7A {
        // F11
        return Some(ShortcutAction::ToggleFullscreen);
    }
    if !ctrl && !shift && vk == 0x74 {
        // F5
        return Some(ShortcutAction::Reload);
    }
    if !ctrl {
        return None;
    }
    match (vk, shift) {
        (0x4E, false) => Some(ShortcutAction::NewWindow), // Ctrl+N
        (0x4F, false) => Some(ShortcutAction::ImportPdf), // Ctrl+O
        (0x57, false) => Some(ShortcutAction::CloseWindow), // Ctrl+W
        (0x52, false) => Some(ShortcutAction::Reload),    // Ctrl+R
        (0x31, false) => Some(ShortcutAction::GoHome),    // Ctrl+1
        (0x30, false) => Some(ShortcutAction::ZoomReset), // Ctrl+0
        (0xBB, false) | (0x6B, false) => Some(ShortcutAction::ZoomIn), // Ctrl+= / Numpad +
        (0xBD, false) | (0x6D, false) => Some(ShortcutAction::ZoomOut), // Ctrl+- / Numpad -
        (0x44, true) => Some(ShortcutAction::OpenDataDir), // Ctrl+Shift+D
        (0x4C, true) => Some(ShortcutAction::OpenLogs),   // Ctrl+Shift+L
        (0x54, true) => Some(ShortcutAction::TileWindows), // Ctrl+Shift+T
        _ => None,
    }
}

fn notify_missing_webview2(hwnd: HWND, detail: &str) {
    let body = format!(
        "Folio 需要 Microsoft Edge WebView2 运行时来渲染阅读界面。\n\n\
         点击「确定」将打开微软官方下载页面，安装后重新启动 Folio 即可。\n\n\
         详情：{detail}"
    );
    if shell_ops::show_ok_cancel_box(hwnd, "缺少 Microsoft Edge WebView2 运行时", &body) {
        shell_ops::open_external_url(WEBVIEW2_DOWNLOAD_URL);
    }
}
