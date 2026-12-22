//! Folio Windows Native Desktop Shell (Pure Rust · Win32 + Edge WebView2)
//! Mirrors `desktop/macos/Sources/` with an integrated custom titlebar,
//! Win32 Job Object process supervision, and multi-window side-by-side reading.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![cfg_attr(not(windows), allow(dead_code))]

mod config;
mod protocol;
mod supervisor;
mod updater;

#[cfg(windows)]
mod app;
#[cfg(windows)]
mod shell_ops;
#[cfg(windows)]
mod single_instance;
#[cfg(windows)]
mod titlebar;
#[cfg(windows)]
mod webview;

#[cfg(windows)]
fn main() {
    use windows::Win32::{
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
        UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext},
    };

    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    let startup = protocol::parse_startup_args(std::env::args().skip(1));
    let Some(_instance_guard) = single_instance::acquire_or_forward(&startup) else {
        return;
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }

    let code = app::run(startup);

    unsafe {
        CoUninitialize();
    }

    if code != 0 {
        std::process::exit(code);
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Folio Windows desktop shell targets Windows (Win32 + WebView2).");
}
