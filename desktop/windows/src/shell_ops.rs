//! Native Win32 shell utilities: external URLs, Explorer reveal, native file dialogs,
//! clipboard access, and inline PDF base64 delivery matching macOS `NativeBridge.swift`.

use crate::protocol;
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    ptr,
};
use windows::Win32::{
    Foundation::{HANDLE, HGLOBAL, HWND},
    System::{
        Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree},
        DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
        Memory::{GLOBAL_ALLOC_FLAGS, GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
        Ole::CF_UNICODETEXT,
    },
    UI::{
        Shell::{
            Common::COMDLG_FILTERSPEC, FOLDERID_Downloads, FOS_ALLOWMULTISELECT, FOS_FILEMUSTEXIST,
            FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT, FileOpenDialog, FileSaveDialog,
            IFileOpenDialog, IFileSaveDialog, IShellItem, KF_FLAG_DEFAULT,
            SHCreateItemFromParsingName, SHGetKnownFolderPath, SIGDN_FILESYSPATH, ShellExecuteW,
        },
        WindowsAndMessaging::{
            IDOK, MB_ICONINFORMATION, MB_OK, MB_OKCANCEL, MessageBoxW, SW_SHOWNORMAL,
        },
    },
};
use windows_core::{PCWSTR, PWSTR, w};

pub const MAX_INLINE_FILE_BYTES: u64 = 32 * 1024 * 1024;

pub fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn from_pwstr(ptr: PWSTR) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    unsafe { ptr.to_string().ok() }
}

pub fn open_external_url(url: &str) {
    if !protocol::is_allowed_external_url(url) {
        return;
    }
    let wide = to_wide(url);
    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

pub fn open_path_in_shell(path: &Path) {
    let wide = to_wide(&path.to_string_lossy());
    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

pub fn open_config_file(path: &Path) {
    let wide = to_wide(&path.to_string_lossy());
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        let _ = Command::new("notepad.exe").arg(path).spawn();
    }
}

pub fn reveal_file_in_explorer(path: &Path) {
    use std::os::windows::process::CommandExt;
    let raw = path.to_string_lossy();
    let clean = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    if clean.contains('"') {
        if let Some(parent) = path.parent() {
            open_path_in_shell(parent);
        }
        return;
    }
    let _ = Command::new("explorer.exe")
        .raw_arg(format!("/select,\"{clean}\""))
        .spawn();
}

pub fn copy_text_to_clipboard(hwnd: HWND, text: &str) {
    if text.is_empty() {
        return;
    }
    let wide = to_wide(text);
    let bytes = wide.len() * std::mem::size_of::<u16>();
    unsafe {
        if OpenClipboard(Some(hwnd)).is_err() {
            return;
        }
        let _ = EmptyClipboard();
        if let Ok(hmem) = GlobalAlloc(GLOBAL_ALLOC_FLAGS(GMEM_MOVEABLE.0), bytes) {
            let dst = GlobalLock(hmem);
            if !dst.is_null() {
                ptr::copy_nonoverlapping(wide.as_ptr().cast::<u8>(), dst.cast::<u8>(), bytes);
                let _ = GlobalUnlock(hmem);
                let _ = SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(hmem.0)));
            }
        }
        let _ = CloseClipboard();
    }
}

pub fn pick_pdf_files(owner: HWND) -> Vec<PathBuf> {
    let mut results = Vec::new();
    unsafe {
        let Ok(dialog): windows_core::Result<IFileOpenDialog> =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
        else {
            return results;
        };
        let _ = dialog.SetTitle(w!("导入 PDF 到 Folio"));
        let _ = dialog.SetOkButtonLabel(w!("导入"));
        if let Ok(opts) = dialog.GetOptions() {
            let _ = dialog
                .SetOptions(opts | FOS_ALLOWMULTISELECT | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM);
        }
        let spec = [COMDLG_FILTERSPEC {
            pszName: w!("PDF 文档 (*.pdf)"),
            pszSpec: w!("*.pdf"),
        }];
        let _ = dialog.SetFileTypes(&spec);
        let _ = dialog.SetDefaultExtension(w!("pdf"));

        if dialog.Show(Some(owner)).is_ok()
            && let Ok(items) = dialog.GetResults()
            && let Ok(count) = items.GetCount()
        {
            for idx in 0..count {
                if let Ok(item) = items.GetItemAt(idx)
                    && let Ok(raw) = item.GetDisplayName(SIGDN_FILESYSPATH)
                {
                    if let Some(s) = from_pwstr(raw) {
                        results.push(PathBuf::from(s));
                    }
                    CoTaskMemFree(Some(raw.0.cast()));
                }
            }
        }
    }
    results
}

pub fn pick_save_pdf_path(owner: HWND, suggested_name: &str) -> Option<PathBuf> {
    unsafe {
        let dialog: IFileSaveDialog =
            CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let _ = dialog.SetTitle(w!("另存为 PDF"));
        if let Ok(opts) = dialog.GetOptions() {
            let _ = dialog.SetOptions(opts | FOS_OVERWRITEPROMPT | FOS_FORCEFILESYSTEM);
        }
        let spec = [COMDLG_FILTERSPEC {
            pszName: w!("PDF 文档 (*.pdf)"),
            pszSpec: w!("*.pdf"),
        }];
        let _ = dialog.SetFileTypes(&spec);
        let _ = dialog.SetDefaultExtension(w!("pdf"));

        let filename = if suggested_name.trim().is_empty() {
            "paper.pdf"
        } else {
            suggested_name
        };
        let wide_name = to_wide(filename);
        let _ = dialog.SetFileName(PCWSTR(wide_name.as_ptr()));

        if let Ok(downloads_raw) = SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None)
        {
            if let Ok(folder_item) =
                SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(downloads_raw.0), None)
            {
                let _ = dialog.SetDefaultFolder(&folder_item);
            }
            CoTaskMemFree(Some(downloads_raw.0.cast()));
        }

        if dialog.Show(Some(owner)).is_ok()
            && let Ok(item) = dialog.GetResult()
            && let Ok(raw) = item.GetDisplayName(SIGDN_FILESYSPATH)
        {
            let path = from_pwstr(raw).map(PathBuf::from);
            CoTaskMemFree(Some(raw.0.cast()));
            return path;
        }
    }
    None
}

pub fn show_info_box(owner: HWND, title: &str, body: &str) {
    let w_title = to_wide(title);
    let w_body = to_wide(body);
    unsafe {
        MessageBoxW(
            Some(owner),
            PCWSTR(w_body.as_ptr()),
            PCWSTR(w_title.as_ptr()),
            MB_OK | MB_ICONINFORMATION,
        );
    }
}

pub fn show_ok_cancel_box(owner: HWND, title: &str, body: &str) -> bool {
    let w_title = to_wide(title);
    let w_body = to_wide(body);
    unsafe {
        MessageBoxW(
            Some(owner),
            PCWSTR(w_body.as_ptr()),
            PCWSTR(w_title.as_ptr()),
            MB_OKCANCEL | MB_ICONINFORMATION,
        ) == IDOK
    }
}

pub fn encode_pdfs_for_bridge(paths: &[PathBuf]) -> (Vec<Value>, Vec<String>) {
    let mut encoded = Vec::new();
    let mut oversized = Vec::new();

    for path in paths {
        let is_pdf = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
        if !is_pdf {
            continue;
        }
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("paper.pdf")
            .to_owned();
        if meta.len() > MAX_INLINE_FILE_BYTES {
            oversized.push(name);
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        encoded.push(json!({
            "name": name,
            "mimeType": "application/pdf",
            "base64": BASE64.encode(bytes),
        }));
    }

    (encoded, oversized)
}

#[allow(dead_code)]
pub fn _keep_hglobal_import(_: HGLOBAL) {}
