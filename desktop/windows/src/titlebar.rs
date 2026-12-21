//! Integrated borderless custom titlebar for Windows 10 & Windows 11.
//! Uses `WS_OVERLAPPEDWINDOW` + `WM_NCCALCSIZE` + DWM 1px top frame extension so the
//! 49px web `.app-header` serves seamlessly as the native titlebar while retaining
//! Win11 rounded corners, native shadows, Aero Snap, and Win+Arrow / Snap Layouts.

use crate::config::{MIN_WINDOW_HEIGHT_DIP, MIN_WINDOW_WIDTH_DIP};
use std::mem::size_of;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::{
        Dwm::{
            DWM_WINDOW_CORNER_PREFERENCE, DWMWA_USE_IMMERSIVE_DARK_MODE,
            DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmExtendFrameIntoClientArea,
            DwmSetWindowAttribute,
        },
        Gdi::{
            GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
            ScreenToClient,
        },
    },
    UI::{
        Controls::MARGINS,
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Input::KeyboardAndMouse::ReleaseCapture,
        WindowsAndMessaging::{
            GWL_STYLE, GetClientRect, GetWindowLongW, GetWindowPlacement, HTCAPTION, HTTOP,
            HTTOPLEFT, HTTOPRIGHT, IsZoomed, MINMAXINFO, NCCALCSIZE_PARAMS, SM_CXFRAME,
            SM_CXPADDEDBORDER, SM_CYFRAME, SW_MAXIMIZE, SW_RESTORE, SWP_FRAMECHANGED,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SendMessageW,
            SetWindowLongW, SetWindowPlacement, SetWindowPos, ShowWindow, WINDOW_STYLE,
            WINDOWPLACEMENT, WM_NCLBUTTONDOWN, WS_OVERLAPPEDWINDOW,
        },
    },
};
use windows_core::BOOL;

pub fn window_dpi(hwnd: HWND) -> u32 {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi == 0 { 96 } else { dpi }
}

pub fn scale_dip(dip: i32, dpi: u32) -> i32 {
    (dip * dpi as i32 + 48) / 96
}

pub fn is_maximized(hwnd: HWND) -> bool {
    unsafe { IsZoomed(hwnd).as_bool() }
}

pub fn apply_window_chrome(hwnd: HWND, dark: bool) {
    unsafe {
        // Extend 1px top margin to preserve Windows 10/11 drop shadow & top border.
        let margins = MARGINS {
            cxLeftWidth: 0,
            cxRightWidth: 0,
            cyTopHeight: 1,
            cyBottomHeight: 0,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

        // Request native Windows 11 rounded corners (gracefully ignored on Windows 10).
        let pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&raw const pref).cast(),
            size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );

        set_immersive_dark_mode(hwnd, dark);

        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

pub fn set_immersive_dark_mode(hwnd: HWND, dark: bool) {
    let value = BOOL::from(dark);
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&raw const value).cast(),
            size_of::<BOOL>() as u32,
        );
    }
}

/// Removes the default Win32 caption bar while preserving resize borders and multi-monitor
/// maximized work-area clipping.
pub fn handle_nccalcsize(
    hwnd: HWND,
    wparam: WPARAM,
    lparam: LPARAM,
    is_fullscreen: bool,
) -> Option<LRESULT> {
    if wparam.0 == 0 {
        return None;
    }
    if is_fullscreen {
        return Some(LRESULT(0));
    }

    let params = lparam.0 as *mut NCCALCSIZE_PARAMS;
    if params.is_null() {
        return None;
    }

    unsafe {
        let dpi = window_dpi(hwnd);
        let pad = GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        let frame_x = GetSystemMetricsForDpi(SM_CXFRAME, dpi) + pad;
        let frame_y = GetSystemMetricsForDpi(SM_CYFRAME, dpi) + pad;

        let rect = &mut (*params).rgrc[0];
        if IsZoomed(hwnd).as_bool() {
            rect.left += frame_x;
            rect.right -= frame_x;
            rect.top += frame_y;
            rect.bottom -= frame_y;
        } else {
            rect.left += frame_x;
            rect.right -= frame_x;
            rect.bottom -= frame_y;
            // Keeping `rect.top` intact removes the 32px standard Win32 titlebar completely.
        }
    }
    Some(LRESULT(0))
}

/// Enables top-edge vertical & corner resizing along the borderless top edge.
pub fn handle_nchittest(hwnd: HWND, lparam: LPARAM, is_fullscreen: bool) -> Option<LRESULT> {
    if is_fullscreen || is_maximized(hwnd) {
        return None;
    }
    let x = (lparam.0 & 0xFFFF) as i16 as i32;
    let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
    let mut pt = POINT { x, y };
    unsafe {
        if !ScreenToClient(hwnd, &mut pt).as_bool() {
            return None;
        }
        let mut client = RECT::default();
        if GetClientRect(hwnd, &mut client).is_err() {
            return None;
        }
        let dpi = window_dpi(hwnd);
        let top_band = scale_dip(6, dpi);
        let corner_band = scale_dip(10, dpi);
        if pt.y >= 0 && pt.y < top_band {
            if pt.x < corner_band {
                return Some(LRESULT(HTTOPLEFT as isize));
            }
            if pt.x >= client.right - corner_band {
                return Some(LRESULT(HTTOPRIGHT as isize));
            }
            return Some(LRESULT(HTTOP as isize));
        }
    }
    None
}

/// Enforces minimum window dimensions (560x460 DIPs) and exact monitor work-area bounds.
pub fn handle_getminmaxinfo(hwnd: HWND, lparam: LPARAM) {
    let mmi = lparam.0 as *mut MINMAXINFO;
    if mmi.is_null() {
        return;
    }
    unsafe {
        let dpi = window_dpi(hwnd);
        (*mmi).ptMinTrackSize.x = scale_dip(MIN_WINDOW_WIDTH_DIP, dpi);
        (*mmi).ptMinTrackSize.y = scale_dip(MIN_WINDOW_HEIGHT_DIP, dpi);

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            let work = info.rcWork;
            let mon = info.rcMonitor;
            (*mmi).ptMaxPosition.x = work.left - mon.left;
            (*mmi).ptMaxPosition.y = work.top - mon.top;
            (*mmi).ptMaxSize.x = work.right - work.left;
            (*mmi).ptMaxSize.y = work.bottom - work.top;
        }
    }
}

pub fn start_window_drag(hwnd: HWND) {
    unsafe {
        let _ = ReleaseCapture();
        let _ = SendMessageW(
            hwnd,
            WM_NCLBUTTONDOWN,
            Some(WPARAM(HTCAPTION as usize)),
            Some(LPARAM(0)),
        );
    }
}

pub fn toggle_maximize(hwnd: HWND) {
    unsafe {
        let cmd = if IsZoomed(hwnd).as_bool() {
            SW_RESTORE
        } else {
            SW_MAXIMIZE
        };
        let _ = ShowWindow(hwnd, cmd);
    }
}

#[derive(Default)]
pub struct FullscreenState {
    pub active: bool,
    saved_placement: WINDOWPLACEMENT,
    saved_style: i32,
}

impl FullscreenState {
    pub fn toggle(&mut self, hwnd: HWND) -> bool {
        unsafe {
            if !self.active {
                self.saved_placement = WINDOWPLACEMENT {
                    length: size_of::<WINDOWPLACEMENT>() as u32,
                    ..Default::default()
                };
                let _ = GetWindowPlacement(hwnd, &mut self.saved_placement);
                self.saved_style = GetWindowLongW(hwnd, GWL_STYLE);

                let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                let mut info = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetMonitorInfoW(monitor, &mut info).as_bool() {
                    let r = info.rcMonitor;
                    let new_style = self.saved_style & !(WS_OVERLAPPEDWINDOW.0 as i32);
                    let _ = SetWindowLongW(hwnd, GWL_STYLE, new_style);
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        r.left,
                        r.top,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
                    );
                    self.active = true;
                }
            } else {
                let restore_style = if self.saved_style != 0 {
                    self.saved_style
                } else {
                    WINDOW_STYLE(WS_OVERLAPPEDWINDOW.0).0 as i32
                };
                let _ = SetWindowLongW(hwnd, GWL_STYLE, restore_style);
                let _ = SetWindowPlacement(hwnd, &self.saved_placement);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
                );
                self.active = false;
            }
        }
        self.active
    }
}
