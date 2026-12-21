//! Single-instance mutex and `WM_COPYDATA` forwarding for PDF files and `folio://` deep links.

use crate::protocol::StartupRequest;
use windows::Win32::{
    Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE, HWND, LPARAM, WPARAM},
    System::{DataExchange::COPYDATASTRUCT, Threading::CreateMutexW},
    UI::WindowsAndMessaging::{
        ASFW_ANY, AllowSetForegroundWindow, FindWindowW, SW_RESTORE, SendMessageW,
        SetForegroundWindow, ShowWindow, WM_COPYDATA,
    },
};
use windows_core::{PCWSTR, w};

pub const WINDOW_CLASS_NAME: PCWSTR = w!("FolioDesktopMainWindow");
const MUTEX_NAME: PCWSTR = w!("Local\\FolioDesktopSingleInstance");
const COPYDATA_TAG: usize = 0x464F_4C49; // "FOLI"

pub struct InstanceGuard(HANDLE);

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Acquires the single-instance mutex. If Folio is already running, activates the
/// existing window, forwards any PDFs / deep links via `WM_COPYDATA`, and returns `None`.
pub fn acquire_or_forward(req: &StartupRequest) -> Option<InstanceGuard> {
    unsafe {
        let Ok(mutex) = CreateMutexW(None, true, MUTEX_NAME) else {
            return None;
        };
        if GetLastError() == ERROR_ALREADY_EXISTS {
            if let Ok(existing) = FindWindowW(WINDOW_CLASS_NAME, PCWSTR::null()) {
                let _ = AllowSetForegroundWindow(ASFW_ANY);
                let _ = ShowWindow(existing, SW_RESTORE);
                let _ = SetForegroundWindow(existing);

                if (req.paper_id.is_some() || !req.pdf_paths.is_empty())
                    && let Ok(payload) = serde_json::to_vec(req)
                {
                    let cds = COPYDATASTRUCT {
                        dwData: COPYDATA_TAG,
                        cbData: payload.len() as u32,
                        lpData: payload.as_ptr().cast_mut().cast(),
                    };
                    let _ = SendMessageW(
                        existing,
                        WM_COPYDATA,
                        Some(WPARAM(0)),
                        Some(LPARAM((&raw const cds) as isize)),
                    );
                }
            }
            let _ = CloseHandle(mutex);
            return None;
        }
        Some(InstanceGuard(mutex))
    }
}

/// Decodes a `WM_COPYDATA` message forwarded from a secondary launch.
pub fn decode_copydata(lparam: LPARAM) -> Option<StartupRequest> {
    let ptr = lparam.0 as *const COPYDATASTRUCT;
    if ptr.is_null() {
        return None;
    }
    unsafe {
        let cds = &*ptr;
        if cds.dwData != COPYDATA_TAG || cds.lpData.is_null() || cds.cbData == 0 {
            return None;
        }
        let slice = std::slice::from_raw_parts(cds.lpData.cast::<u8>(), cds.cbData as usize);
        serde_json::from_slice(slice).ok()
    }
}

#[allow(dead_code)]
pub fn _keep_hwnd(_: HWND) {}
