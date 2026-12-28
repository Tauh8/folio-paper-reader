//! Signed Windows in-app auto-updater mirroring `desktop/macos/Sources/Updates.swift`.
//!
//! Security model:
//! - Fetches the signed update manifest from the dedicated public `folio-updates` branch
//!   (`folio-win-x64.json` / `folio-win-arm64.json`).
//! - Verifies the RFC 8032 Ed25519 signature over the exact manifest payload bytes using the
//!   same pinned public key as macOS Sparkle (`SUPublicEDKey`).
//! - Pins installer download URLs strictly to official GitHub Release assets matching
//!   `Folio-v<semver>-win-<arch>-setup.exe` over HTTPS (blocking HTTPS -> HTTP downgrades).
//! - Verifies exact byte length and SHA-256 digest after download AND again immediately before
//!   executing the installer on restart or exit.

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    fs::{self, File},
    io::Read,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

/// Same Ed25519 release signing public key pinned in `desktop/macos/Resources/Info.plist`.
pub const PUBLIC_ED25519_KEY_B64: &str = "rfqgMgaDjwSvwRSQUnRzLrcyIYTG/FwJNSCVwy2uj8E=";
pub const GITHUB_REPO: &str = "Tauh8/folio-paper-reader";
pub const UPDATES_BRANCH: &str = "folio-updates";
pub const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_FEED_BYTES: usize = 256 * 1024;
pub const SNOOZE_SECONDS: f64 = 86_400.0;
pub const CHECK_INTERVAL_SECONDS: u64 = 3600;
pub const STARTUP_DELAY_SECONDS: u64 = 8;

pub fn target_arch() -> &'static str {
    #[cfg(target_arch = "aarch64")]
    {
        "arm64"
    }
    #[cfg(not(target_arch = "aarch64"))]
    {
        "x64"
    }
}

pub fn feed_url_for_arch(arch: &str) -> String {
    format!(
        "https://raw.githubusercontent.com/{GITHUB_REPO}/{UPDATES_BRANCH}/folio-win-{arch}.json"
    )
}

pub fn expected_installer_filename(version: &str, arch: &str) -> String {
    format!("Folio-v{version}-win-{arch}-setup.exe")
}

pub fn expected_installer_url(version: &str, arch: &str) -> String {
    let file = expected_installer_filename(version, arch);
    format!("https://github.com/{GITHUB_REPO}/releases/download/v{version}/{file}")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub beta: Option<u64>,
}

impl SemVer {
    pub fn parse(raw: &str) -> Option<Self> {
        let s = raw.strip_prefix('v').unwrap_or(raw);
        let (core, beta) = match s.split_once("-beta.") {
            Some((c, b)) => {
                if b.is_empty() || !b.bytes().all(|ch| ch.is_ascii_digit()) {
                    return None;
                }
                (c, Some(b.parse::<u64>().ok()?))
            }
            None => {
                if s.contains('-') || s.contains('+') {
                    return None;
                }
                (s, None)
            }
        };
        let mut parts = core.split('.');
        let major_s = parts.next()?;
        let minor_s = parts.next()?;
        let patch_s = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        for p in [major_s, minor_s, patch_s] {
            if p.is_empty() || !p.bytes().all(|ch| ch.is_ascii_digit()) {
                return None;
            }
        }
        Some(Self {
            major: major_s.parse().ok()?,
            minor: minor_s.parse().ok()?,
            patch: patch_s.parse().ok()?,
            beta,
        })
    }

    pub fn is_beta(&self) -> bool {
        self.beta.is_some()
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.beta, other.beta) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a.cmp(&b),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedFeedEnvelope {
    pub schema: u32,
    #[serde(rename = "edSignature")]
    pub ed_signature: String,
    pub payload: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeedPayload {
    pub arch: String,
    pub items: Vec<FeedItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FeedItem {
    pub version: String,
    #[serde(default = "default_channel")]
    pub channel: String,
    #[serde(rename = "pubDate", default)]
    pub pub_date: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
    #[serde(default)]
    pub summary: String,
}

fn default_channel() -> String {
    "stable".into()
}

pub fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn decode_verifying_key(pub_b64: &str) -> Result<VerifyingKey, String> {
    let raw = BASE64
        .decode(pub_b64.trim())
        .map_err(|_| "更新签名公钥格式无效".to_owned())?;
    let bytes: [u8; 32] = raw
        .try_into()
        .map_err(|_| "更新签名公钥长度无效".to_owned())?;
    VerifyingKey::from_bytes(&bytes).map_err(|_| "更新签名公钥无效".to_owned())
}

pub fn verify_and_parse_feed_with_key(
    raw_json: &str,
    expected_arch: &str,
    pub_b64: &str,
) -> Result<FeedPayload, String> {
    let envelope: SignedFeedEnvelope =
        serde_json::from_str(raw_json).map_err(|_| "更新清单格式无法解析".to_owned())?;
    if envelope.schema != 1 {
        return Err("不支持的更新清单版本".into());
    }

    let key = decode_verifying_key(pub_b64)?;
    let sig_bytes = BASE64
        .decode(envelope.ed_signature.trim())
        .map_err(|_| "更新清单签名编码无效".to_owned())?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "更新清单签名长度无效".to_owned())?;
    let sig = Signature::from_bytes(&sig_arr);
    key.verify_strict(envelope.payload.as_bytes(), &sig)
        .map_err(|_| "更新清单签名校验未通过".to_owned())?;

    let payload: FeedPayload =
        serde_json::from_str(&envelope.payload).map_err(|_| "更新清单内容无法解析".to_owned())?;
    if payload.arch != expected_arch {
        return Err("更新清单架构不匹配".into());
    }

    for item in &payload.items {
        let Some(ver) = SemVer::parse(&item.version) else {
            return Err(format!("更新清单包含无效版本号: {}", item.version));
        };
        let expected_channel = if ver.is_beta() { "beta" } else { "stable" };
        if item.channel != expected_channel {
            return Err("更新清单通道声明不一致".into());
        }
        let expected_url = expected_installer_url(&item.version, expected_arch);
        if item.url != expected_url {
            return Err("更新下载地址未通过白名单校验".into());
        }
        if item.bytes == 0 || item.bytes > MAX_INSTALLER_BYTES {
            return Err("更新安装包体积超出允许范围".into());
        }
        if !is_valid_sha256_hex(&item.sha256) {
            return Err("更新安装包摘要格式无效".into());
        }
    }

    Ok(payload)
}

pub fn verify_and_parse_feed(raw_json: &str, expected_arch: &str) -> Result<FeedPayload, String> {
    verify_and_parse_feed_with_key(raw_json, expected_arch, PUBLIC_ED25519_KEY_B64)
}

pub fn select_update<'a>(
    payload: &'a FeedPayload,
    current_version: &str,
    allow_beta: bool,
) -> Option<&'a FeedItem> {
    let current = SemVer::parse(current_version)?;
    let mut best: Option<(SemVer, &'a FeedItem)> = None;
    for item in &payload.items {
        let Some(ver) = SemVer::parse(&item.version) else {
            continue;
        };
        if ver.is_beta() && !allow_beta {
            continue;
        }
        if ver <= current {
            continue;
        }
        if best.as_ref().is_none_or(|(b, _)| ver > *b) {
            best = Some((ver, item));
        }
    }
    best.map(|(_, item)| item)
}

pub fn verify_file_sha256(
    path: &Path,
    expected_hex: &str,
    expected_bytes: u64,
) -> Result<(), String> {
    let meta = fs::metadata(path).map_err(|_| "找不到已下载的更新安装包".to_owned())?;
    if meta.len() != expected_bytes {
        return Err("更新安装包大小与签名清单不一致".into());
    }
    let mut file = File::open(path).map_err(|_| "无法读取已下载的更新安装包".to_owned())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "校验更新安装包时读取失败".to_owned())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = hex_lower(&hasher.finalize());
    if actual != expected_hex {
        return Err("更新安装包 SHA-256 校验未通过".into());
    }
    Ok(())
}

pub fn hex_lower(bytes: &[u8]) -> String {
    const LUT: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(LUT[(b >> 4) as usize] as char);
        out.push(LUT[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn unix_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdaterPrefs {
    #[serde(default = "default_true")]
    pub automatic: bool,
    #[serde(default)]
    pub download: bool,
    #[serde(default)]
    pub beta: bool,
    #[serde(default)]
    pub last_check: f64,
    #[serde(default)]
    pub snooze_version: String,
    #[serde(default)]
    pub snooze_until: f64,
}

fn default_true() -> bool {
    true
}

impl Default for UpdaterPrefs {
    fn default() -> Self {
        Self {
            automatic: true,
            download: false,
            beta: false,
            last_check: 0.0,
            snooze_version: String::new(),
            snooze_until: 0.0,
        }
    }
}

impl UpdaterPrefs {
    pub fn load(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(self) {
            let _ = fs::write(path, json);
        }
    }

    pub fn is_snoozed(&self, version: &str, now: f64) -> bool {
        !version.is_empty() && self.snooze_version == version && self.snooze_until > now
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PendingInstallMode {
    SilentAndRelaunch,
    SilentOnExit,
}

/// Builds Inno Setup command-line arguments for silent in-app upgrades.
/// When running from an installed folder (`unins000.exe` exists), Inno Setup automatically
/// reuses the recorded install directory and user preferences; when running from a portable
/// folder, `/DIR=<exe_dir>` updates the current folder in place.
pub fn build_installer_args(
    mode: PendingInstallMode,
    exe_dir: &Path,
    has_uninstaller: bool,
) -> Vec<String> {
    let mut args = vec![
        match mode {
            PendingInstallMode::SilentAndRelaunch => "/SILENT".to_owned(),
            PendingInstallMode::SilentOnExit => "/VERYSILENT".to_owned(),
        },
        "/SP-".to_owned(),
        "/SUPPRESSMSGBOXES".to_owned(),
        "/CLOSEAPPLICATIONS".to_owned(),
        "/NORESTART".to_owned(),
    ];
    if mode == PendingInstallMode::SilentAndRelaunch {
        args.push("/LAUNCHAFTERUPDATE".to_owned());
    }
    if !has_uninstaller {
        let clean = exe_dir.to_string_lossy();
        let clean = clean.strip_prefix(r"\\?\").unwrap_or(&clean);
        if !clean.is_empty() && !clean.contains('"') {
            args.push(format!("/DIR={clean}"));
            args.push("/NOICONS".to_owned());
        }
    }
    args
}

pub fn truncate_summary(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

pub fn cleanup_stale_installers(updates_dir: &Path, keep_filename: Option<&str>) {
    let Ok(entries) = fs::read_dir(updates_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if keep_filename.is_some_and(|k| k == name_str) {
            continue;
        }
        if name_str.ends_with(".exe") || name_str.ends_with(".part") {
            let _ = fs::remove_file(path);
        }
    }
}

pub struct UpdateView<'a> {
    pub phase: &'a str,
    pub manual: bool,
    pub version: &'a str,
    pub summary: &'a str,
    pub bytes: u64,
    pub progress: f64,
    pub message: &'a str,
}

pub fn make_update_payload(view: &UpdateView<'_>, prefs: &UpdaterPrefs) -> Value {
    json!({
        "phase": view.phase,
        "manual": view.manual,
        "version": view.version,
        "summary": view.summary,
        "bytes": view.bytes,
        "progress": view.progress,
        "message": view.message,
        "automatic": prefs.automatic,
        "download": prefs.download,
        "beta": prefs.beta,
        "lastCheck": prefs.last_check,
    })
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use crate::{
        app::{AppEvent, post_app_event},
        config::AppConfig,
        protocol,
        shell_ops::to_wide,
    };
    use std::{
        ffi::c_void,
        io::Write,
        os::windows::process::CommandExt,
        path::PathBuf,
        process::Command,
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering},
        },
        thread,
        time::{Duration, Instant},
    };
    use url::Url;
    use windows::Win32::Networking::WinHttp::{
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
        WINHTTP_FLAG_REFRESH, WINHTTP_FLAG_SECURE, WINHTTP_OPTION_REDIRECT_POLICY,
        WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP, WINHTTP_QUERY_CONTENT_LENGTH,
        WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE, WinHttpCloseHandle, WinHttpConnect,
        WinHttpOpen, WinHttpOpenRequest, WinHttpQueryHeaders, WinHttpReadData,
        WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetOption, WinHttpSetTimeouts,
    };
    use windows_core::{PCWSTR, w};

    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    struct WinHttpHandle(*mut c_void);

    impl WinHttpHandle {
        fn new(raw: *mut c_void) -> Option<Self> {
            if raw.is_null() { None } else { Some(Self(raw)) }
        }
    }

    impl Drop for WinHttpHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    fn open_https_request(
        raw_url: &str,
        connect_timeout_ms: i32,
        receive_timeout_ms: i32,
    ) -> Result<(WinHttpHandle, WinHttpHandle, WinHttpHandle, Option<u64>), String> {
        let parsed = Url::parse(raw_url).map_err(|_| "更新地址格式无效".to_owned())?;
        if parsed.scheme() != "https" {
            return Err("更新连接必须使用 HTTPS".into());
        }
        let host = parsed
            .host_str()
            .ok_or_else(|| "更新地址缺少主机名".to_owned())?;
        let port = parsed.port_or_known_default().unwrap_or(443);
        let mut object = parsed.path().to_owned();
        if object.is_empty() {
            object.push('/');
        }
        if let Some(q) = parsed.query() {
            object.push('?');
            object.push_str(q);
        }

        let agent = to_wide(&format!("Folio/{} (Windows)", protocol::APP_VERSION));
        let session = unsafe {
            WinHttpHandle::new(WinHttpOpen(
                PCWSTR(agent.as_ptr()),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                PCWSTR::null(),
                PCWSTR::null(),
                0,
            ))
            .or_else(|| {
                WinHttpHandle::new(WinHttpOpen(
                    PCWSTR(agent.as_ptr()),
                    WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
                    PCWSTR::null(),
                    PCWSTR::null(),
                    0,
                ))
            })
        }
        .ok_or_else(|| "无法初始化网络连接".to_owned())?;

        unsafe {
            let _ = WinHttpSetTimeouts(
                session.0,
                connect_timeout_ms,
                connect_timeout_ms,
                connect_timeout_ms,
                receive_timeout_ms,
            );
        }

        let host_w = to_wide(host);
        let connect = unsafe {
            WinHttpHandle::new(WinHttpConnect(session.0, PCWSTR(host_w.as_ptr()), port, 0))
        }
        .ok_or_else(|| "无法连接更新服务器".to_owned())?;

        let obj_w = to_wide(&object);
        let request = unsafe {
            WinHttpHandle::new(WinHttpOpenRequest(
                connect.0,
                w!("GET"),
                PCWSTR(obj_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                std::ptr::null(),
                WINHTTP_FLAG_SECURE | WINHTTP_FLAG_REFRESH,
            ))
        }
        .ok_or_else(|| "无法创建更新请求".to_owned())?;

        let redirect_policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP.to_ne_bytes();
        unsafe {
            let _ = WinHttpSetOption(
                Some(request.0.cast::<c_void>()),
                WINHTTP_OPTION_REDIRECT_POLICY,
                Some(&redirect_policy),
            );
            WinHttpSendRequest(request.0, None, None, 0, 0, 0)
                .map_err(|_| "连接更新服务器失败，请检查网络或代理设置".to_owned())?;
            WinHttpReceiveResponse(request.0, std::ptr::null_mut())
                .map_err(|_| "等待更新服务器响应超时".to_owned())?;
        }

        let mut status: u32 = 0;
        let mut status_len = std::mem::size_of::<u32>() as u32;
        unsafe {
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                PCWSTR::null(),
                Some((&mut status as *mut u32).cast::<c_void>()),
                &mut status_len,
                std::ptr::null_mut(),
            )
            .map_err(|_| "无法读取更新服务器状态码".to_owned())?;
        }
        if status != 200 {
            return Err(format!("更新服务器返回异常状态（HTTP {status}）"));
        }

        let mut cl_buf = [0u16; 64];
        let mut cl_bytes = (cl_buf.len() * std::mem::size_of::<u16>()) as u32;
        let content_length = unsafe {
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_CONTENT_LENGTH,
                PCWSTR::null(),
                Some(cl_buf.as_mut_ptr().cast::<c_void>()),
                &mut cl_bytes,
                std::ptr::null_mut(),
            )
            .ok()
            .and_then(|_| {
                let units = (cl_bytes as usize) / 2;
                String::from_utf16(&cl_buf[..units]).ok()
            })
            .and_then(|s| s.trim().parse::<u64>().ok())
        };

        Ok((session, connect, request, content_length))
    }

    fn fetch_https_text(url: &str, cancel: &AtomicBool) -> Result<String, String> {
        let (_session, _connect, request, _) = open_https_request(url, 15_000, 20_000)?;
        let mut data = Vec::with_capacity(4096);
        let mut chunk = [0u8; 8192];
        loop {
            if cancel.load(AtomicOrdering::SeqCst) {
                return Err("已取消检查".into());
            }
            let mut read: u32 = 0;
            unsafe {
                WinHttpReadData(
                    request.0,
                    chunk.as_mut_ptr().cast::<c_void>(),
                    chunk.len() as u32,
                    &mut read,
                )
                .map_err(|_| "读取更新清单失败".to_owned())?;
            }
            if read == 0 {
                break;
            }
            if data.len() + (read as usize) > MAX_FEED_BYTES {
                return Err("更新清单体积异常".into());
            }
            data.extend_from_slice(&chunk[..read as usize]);
        }
        String::from_utf8(data).map_err(|_| "更新清单编码不是 UTF-8".to_owned())
    }

    fn download_installer_verified<F>(
        item: &FeedItem,
        dest_exe: &Path,
        cancel: &AtomicBool,
        mut on_progress: F,
    ) -> Result<(), String>
    where
        F: FnMut(u64, u64),
    {
        if let Some(parent) = dest_exe.parent() {
            fs::create_dir_all(parent).map_err(|_| "无法创建更新缓存目录".to_owned())?;
        }
        let part_path = dest_exe.with_extension("exe.part");
        let _ = fs::remove_file(&part_path);

        let (_session, _connect, request, content_len) =
            open_https_request(&item.url, 20_000, 60_000)?;
        let expected_total = content_len.unwrap_or(item.bytes).max(item.bytes);

        let mut file = File::create(&part_path).map_err(|_| "无法写入更新安装包缓存".to_owned())?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 64 * 1024];
        let mut received: u64 = 0;
        let mut last_tick = Instant::now();

        loop {
            if cancel.load(AtomicOrdering::SeqCst) {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err("已取消下载".into());
            }
            let mut read: u32 = 0;
            let read_ok = unsafe {
                WinHttpReadData(
                    request.0,
                    buf.as_mut_ptr().cast::<c_void>(),
                    buf.len() as u32,
                    &mut read,
                )
            };
            if read_ok.is_err() {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err("下载更新安装包时网络中断".into());
            }
            if read == 0 {
                break;
            }
            let slice = &buf[..read as usize];
            received += read as u64;
            if received > MAX_INSTALLER_BYTES || received > item.bytes + 1024 * 1024 {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err("下载文件大小与签名清单不符".into());
            }
            if file.write_all(slice).is_err() {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err("保存更新安装包时磁盘写入失败".into());
            }
            hasher.update(slice);
            if last_tick.elapsed() >= Duration::from_millis(100) {
                last_tick = Instant::now();
                on_progress(received, expected_total);
            }
        }

        file.flush().map_err(|_| "保存更新安装包失败".to_owned())?;
        drop(file);

        if received != item.bytes {
            let _ = fs::remove_file(&part_path);
            return Err("下载的更新安装包不完整，请重试".into());
        }
        let digest = hex_lower(&hasher.finalize());
        if digest != item.sha256 {
            let _ = fs::remove_file(&part_path);
            return Err("更新安装包校验未通过，已自动丢弃".into());
        }

        let _ = fs::remove_file(dest_exe);
        fs::rename(&part_path, dest_exe).map_err(|_| "无法完成更新文件准备".to_owned())?;
        Ok(())
    }

    #[derive(Debug, Clone)]
    struct StagedUpdate {
        item: FeedItem,
        installer_path: PathBuf,
    }

    struct UpdaterInner {
        config: AppConfig,
        prefs: UpdaterPrefs,
        phase: String,
        manual: bool,
        version: String,
        summary: String,
        bytes: u64,
        progress: f64,
        message: String,
        dismissed_version: String,
        candidate: Option<FeedItem>,
        staged: Option<StagedUpdate>,
        pending_install: Option<PendingInstallMode>,
        active_job: Option<(u64, Arc<AtomicBool>)>,
    }

    impl UpdaterInner {
        fn snapshot(&self) -> Value {
            make_update_payload(
                &UpdateView {
                    phase: &self.phase,
                    manual: self.manual,
                    version: &self.version,
                    summary: &self.summary,
                    bytes: self.bytes,
                    progress: self.progress,
                    message: &self.message,
                },
                &self.prefs,
            )
        }

        fn emit(&self) {
            post_app_event(AppEvent::UpdateStateChanged(self.snapshot()));
        }

        fn set_phase(&mut self, phase: &str) {
            self.phase = phase.to_owned();
            self.emit();
        }
    }

    #[derive(Clone)]
    pub struct WindowsUpdater {
        inner: Arc<Mutex<UpdaterInner>>,
        job_seq: Arc<AtomicU64>,
        stop_bg: Arc<AtomicBool>,
    }

    impl WindowsUpdater {
        pub fn new(config: AppConfig) -> Self {
            let prefs = UpdaterPrefs::load(&config.updater_prefs_file);
            Self {
                inner: Arc::new(Mutex::new(UpdaterInner {
                    config,
                    prefs,
                    phase: "idle".into(),
                    manual: false,
                    version: String::new(),
                    summary: String::new(),
                    bytes: 0,
                    progress: 0.0,
                    message: String::new(),
                    dismissed_version: String::new(),
                    candidate: None,
                    staged: None,
                    pending_install: None,
                    active_job: None,
                })),
                job_seq: Arc::new(AtomicU64::new(1)),
                stop_bg: Arc::new(AtomicBool::new(false)),
            }
        }

        pub fn start(&self) {
            let updates_dir = self.inner.lock().unwrap().config.updates_dir.clone();
            cleanup_stale_installers(&updates_dir, None);

            let this = self.clone();
            let stop = self.stop_bg.clone();
            thread::spawn(move || {
                // Delay initial check so cold startup remains instantaneous.
                for _ in 0..(STARTUP_DELAY_SECONDS * 2) {
                    if stop.load(AtomicOrdering::SeqCst) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(500));
                }
                loop {
                    if stop.load(AtomicOrdering::SeqCst) {
                        return;
                    }
                    let should_check = {
                        let guard = this.inner.lock().unwrap();
                        guard.prefs.automatic
                            && guard.active_job.is_none()
                            && guard.phase == "idle"
                            && guard.pending_install.is_none()
                    };
                    if should_check {
                        this.begin_check(false);
                    }
                    for _ in 0..(CHECK_INTERVAL_SECONDS * 2) {
                        if stop.load(AtomicOrdering::SeqCst) {
                            return;
                        }
                        thread::sleep(Duration::from_millis(500));
                    }
                }
            });
        }

        pub fn shutdown(&self) {
            self.stop_bg.store(true, AtomicOrdering::SeqCst);
            let guard = self.inner.lock().unwrap();
            if let Some((_, cancel)) = &guard.active_job {
                cancel.store(true, AtomicOrdering::SeqCst);
            }
        }

        pub fn snapshot_json(&self) -> Value {
            self.inner.lock().unwrap().snapshot()
        }

        pub fn act(&self, command: &str, value: bool) {
            match command {
                "automatic" => {
                    let mut guard = self.inner.lock().unwrap();
                    guard.prefs.automatic = value;
                    guard.prefs.save(&guard.config.updater_prefs_file);
                    guard.emit();
                }
                "download" => {
                    let mut guard = self.inner.lock().unwrap();
                    guard.prefs.download = value;
                    guard.prefs.save(&guard.config.updater_prefs_file);
                    guard.emit();
                }
                "beta" => {
                    let should_recheck = {
                        let mut guard = self.inner.lock().unwrap();
                        guard.prefs.beta = value;
                        guard.prefs.save(&guard.config.updater_prefs_file);
                        guard.emit();
                        guard.prefs.automatic && guard.active_job.is_none()
                    };
                    if should_recheck {
                        self.begin_check(false);
                    }
                }
                "check" => {
                    self.begin_check(true);
                }
                "cancel" => {
                    let mut guard = self.inner.lock().unwrap();
                    if matches!(
                        guard.phase.as_str(),
                        "checking" | "downloading" | "preparing"
                    ) {
                        if let Some((_, cancel)) = guard.active_job.take() {
                            cancel.store(true, AtomicOrdering::SeqCst);
                        }
                        guard.manual = false;
                        guard.progress = 0.0;
                        guard.set_phase("idle");
                    }
                }
                "close" | "later" => {
                    let mut guard = self.inner.lock().unwrap();
                    if !matches!(
                        guard.phase.as_str(),
                        "available" | "ready" | "current" | "error"
                    ) {
                        return;
                    }
                    if guard.phase == "available" {
                        if command == "later" {
                            guard.prefs.snooze_version = guard.version.clone();
                            guard.prefs.snooze_until = unix_now() + SNOOZE_SECONDS;
                            guard.prefs.save(&guard.config.updater_prefs_file);
                        } else {
                            guard.dismissed_version = guard.version.clone();
                        }
                    } else if guard.phase == "ready" && command == "later" {
                        // "退出时安装"
                        if guard.staged.is_some() {
                            guard.pending_install = Some(PendingInstallMode::SilentOnExit);
                        }
                    }
                    guard.manual = false;
                    guard.set_phase("idle");
                }
                "install" => {
                    let candidate = {
                        let mut guard = self.inner.lock().unwrap();
                        if guard.phase != "available" {
                            return;
                        }
                        let Some(item) = guard.candidate.clone() else {
                            return;
                        };
                        guard.manual = true;
                        guard.message.clear();
                        guard.progress = 0.0;
                        guard.set_phase("preparing");
                        item
                    };
                    self.begin_download(candidate, true);
                }
                "restart" => {
                    let ready_to_quit = {
                        let mut guard = self.inner.lock().unwrap();
                        if guard.phase != "ready" {
                            return;
                        }
                        let Some(staged) = guard.staged.clone() else {
                            guard.message = "更新安装包尚未就绪，请重新检查更新".into();
                            guard.set_phase("error");
                            return;
                        };
                        if let Err(err) = verify_file_sha256(
                            &staged.installer_path,
                            &staged.item.sha256,
                            staged.item.bytes,
                        ) {
                            guard.staged = None;
                            guard.message = err;
                            guard.set_phase("error");
                            return;
                        }
                        guard.pending_install = Some(PendingInstallMode::SilentAndRelaunch);
                        guard.manual = true;
                        guard.set_phase("restarting");
                        true
                    };
                    if ready_to_quit {
                        post_app_event(AppEvent::QuitForUpdate);
                    }
                }
                _ => {}
            }
        }

        fn begin_check(&self, manual: bool) {
            let (job_id, cancel, allow_beta, auto_download, updates_dir) = {
                let mut guard = self.inner.lock().unwrap();
                if guard.active_job.is_some() {
                    if manual {
                        guard.manual = true;
                        if guard.phase == "idle" {
                            guard.set_phase("checking");
                        } else {
                            guard.emit();
                        }
                    }
                    return;
                }
                let id = self.job_seq.fetch_add(1, AtomicOrdering::SeqCst);
                let cancel = Arc::new(AtomicBool::new(false));
                guard.active_job = Some((id, cancel.clone()));
                if manual {
                    guard.manual = true;
                    guard.message.clear();
                    guard.progress = 0.0;
                    guard.set_phase("checking");
                }
                (
                    id,
                    cancel,
                    guard.prefs.beta,
                    guard.prefs.download,
                    guard.config.updates_dir.clone(),
                )
            };

            let this = self.clone();
            thread::spawn(move || {
                let arch = target_arch();
                let url = feed_url_for_arch(arch);
                let result = fetch_https_text(&url, &cancel)
                    .and_then(|raw| verify_and_parse_feed(&raw, arch));

                if cancel.load(AtomicOrdering::SeqCst) {
                    return;
                }

                let mut auto_dl_item: Option<FeedItem> = None;
                {
                    let mut guard = this.inner.lock().unwrap();
                    if guard.active_job.as_ref().map(|(id, _)| *id) != Some(job_id) {
                        return;
                    }
                    guard.active_job = None;
                    let is_manual = guard.manual || manual;

                    match result {
                        Ok(feed) => {
                            let now = unix_now();
                            guard.prefs.last_check = now;
                            guard.prefs.save(&guard.config.updater_prefs_file);

                            if let Some(item) =
                                select_update(&feed, protocol::APP_VERSION, allow_beta).cloned()
                            {
                                let filename = expected_installer_filename(&item.version, arch);
                                let target_exe = updates_dir.join(&filename);
                                let already_verified =
                                    verify_file_sha256(&target_exe, &item.sha256, item.bytes)
                                        .is_ok();

                                guard.version = item.version.clone();
                                guard.bytes = item.bytes;
                                guard.summary = truncate_summary(&item.summary, 600);
                                guard.message.clear();
                                guard.progress = if already_verified { 1.0 } else { 0.0 };
                                guard.candidate = Some(item.clone());

                                if already_verified {
                                    guard.staged = Some(StagedUpdate {
                                        item: item.clone(),
                                        installer_path: target_exe,
                                    });
                                    let suppressed = !is_manual
                                        && (guard.dismissed_version == item.version
                                            || guard.prefs.is_snoozed(&item.version, now));
                                    if !suppressed {
                                        guard.set_phase("ready");
                                    } else {
                                        guard.emit();
                                    }
                                } else {
                                    let suppressed = !is_manual
                                        && (guard.dismissed_version == item.version
                                            || guard.prefs.is_snoozed(&item.version, now));
                                    if !is_manual && auto_download && !suppressed {
                                        auto_dl_item = Some(item);
                                        guard.emit();
                                    } else if !suppressed {
                                        guard.set_phase("available");
                                    } else {
                                        guard.emit();
                                    }
                                }
                            } else {
                                guard.candidate = None;
                                if is_manual {
                                    guard.version.clear();
                                    guard.summary.clear();
                                    guard.bytes = 0;
                                    guard.message.clear();
                                    guard.set_phase("current");
                                } else {
                                    guard.emit();
                                }
                            }
                        }
                        Err(err) => {
                            if is_manual {
                                guard.message = err;
                                guard.set_phase("error");
                            }
                        }
                    }
                }

                if let Some(item) = auto_dl_item {
                    this.begin_download(item, false);
                }
            });
        }

        fn begin_download(&self, item: FeedItem, manual: bool) {
            let (job_id, cancel, updates_dir) = {
                let mut guard = self.inner.lock().unwrap();
                if let Some((_, old_cancel)) = guard.active_job.take() {
                    old_cancel.store(true, AtomicOrdering::SeqCst);
                }
                let id = self.job_seq.fetch_add(1, AtomicOrdering::SeqCst);
                let cancel = Arc::new(AtomicBool::new(false));
                guard.active_job = Some((id, cancel.clone()));
                guard.version = item.version.clone();
                guard.bytes = item.bytes;
                guard.summary = truncate_summary(&item.summary, 600);
                guard.progress = 0.0;
                guard.message.clear();
                if manual {
                    guard.manual = true;
                    guard.set_phase("downloading");
                }
                (id, cancel, guard.config.updates_dir.clone())
            };

            let this = self.clone();
            thread::spawn(move || {
                let arch = target_arch();
                let filename = expected_installer_filename(&item.version, arch);
                let dest_exe = updates_dir.join(&filename);

                let already_ok = verify_file_sha256(&dest_exe, &item.sha256, item.bytes).is_ok();
                let dl_res = if already_ok {
                    Ok(())
                } else {
                    download_installer_verified(&item, &dest_exe, &cancel, |done, total| {
                        let mut guard = this.inner.lock().unwrap();
                        if guard.active_job.as_ref().map(|(id, _)| *id) != Some(job_id) {
                            return;
                        }
                        if total > 0 {
                            guard.bytes = total;
                            guard.progress = (done as f64 / total as f64).clamp(0.0, 1.0);
                        }
                        if guard.manual {
                            guard.phase = "downloading".into();
                            guard.emit();
                        }
                    })
                };

                if cancel.load(AtomicOrdering::SeqCst) {
                    return;
                }

                if dl_res.is_ok() {
                    let mut guard = this.inner.lock().unwrap();
                    if guard.active_job.as_ref().map(|(id, _)| *id) != Some(job_id) {
                        return;
                    }
                    if guard.manual {
                        guard.progress = 1.0;
                        guard.set_phase("extracting");
                    }
                }

                let final_res =
                    dl_res.and_then(|_| verify_file_sha256(&dest_exe, &item.sha256, item.bytes));

                let mut guard = this.inner.lock().unwrap();
                if guard.active_job.as_ref().map(|(id, _)| *id) != Some(job_id) {
                    return;
                }
                guard.active_job = None;

                match final_res {
                    Ok(()) => {
                        cleanup_stale_installers(&updates_dir, Some(&filename));
                        guard.staged = Some(StagedUpdate {
                            item,
                            installer_path: dest_exe,
                        });
                        guard.progress = 1.0;
                        guard.message.clear();
                        guard.set_phase("ready");
                    }
                    Err(err) => {
                        let _ = fs::remove_file(&dest_exe);
                        if guard.manual || manual {
                            guard.progress = 0.0;
                            guard.message = err;
                            guard.set_phase("error");
                        }
                    }
                }
            });
        }

        /// Called during clean app exit after the backend supervisor has been stopped.
        /// Re-verifies the downloaded installer's SHA-256 right before spawning Inno Setup.
        pub fn launch_pending_installer_on_exit(&self) {
            let (mode, staged, exe_dir) = {
                let mut guard = self.inner.lock().unwrap();
                let Some(mode) = guard.pending_install.take() else {
                    return;
                };
                let Some(staged) = guard.staged.clone() else {
                    return;
                };
                (mode, staged, guard.config.exe_dir.clone())
            };

            if verify_file_sha256(
                &staged.installer_path,
                &staged.item.sha256,
                staged.item.bytes,
            )
            .is_err()
            {
                return;
            }

            let has_uninstaller = exe_dir.join("unins000.exe").is_file();
            let args = build_installer_args(mode, &exe_dir, has_uninstaller);
            let _ = Command::new(&staged.installer_path)
                .args(&args)
                .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
                .spawn();
        }
    }
}

#[cfg(windows)]
pub use win_impl::WindowsUpdater;

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn signed_feed_fixture(payload: &FeedPayload) -> (String, String) {
        let signing = SigningKey::from_bytes(&[7u8; 32]);
        let pub_b64 = BASE64.encode(signing.verifying_key().to_bytes());
        let payload_str = serde_json::to_string(payload).unwrap();
        let sig = signing.sign(payload_str.as_bytes());
        let envelope = SignedFeedEnvelope {
            schema: 1,
            ed_signature: BASE64.encode(sig.to_bytes()),
            payload: payload_str,
        };
        (serde_json::to_string(&envelope).unwrap(), pub_b64)
    }

    #[test]
    fn parses_and_compares_semver_with_betas() {
        let v1 = SemVer::parse("1.0.0").unwrap();
        let v1_beta1 = SemVer::parse("1.0.0-beta.1").unwrap();
        let v1_beta2 = SemVer::parse("1.0.0-beta.2").unwrap();
        let v010 = SemVer::parse("0.10.0").unwrap();
        let v101 = SemVer::parse("1.0.1").unwrap();

        assert!(v010 < v1_beta1);
        assert!(v1_beta1 < v1_beta2);
        assert!(v1_beta2 < v1);
        assert!(v1 < v101);
        assert_eq!(SemVer::parse("v1.0.0"), Some(v1));
        assert_eq!(SemVer::parse("1.0"), None);
        assert_eq!(SemVer::parse("1.0.0-rc.1"), None);
    }

    #[test]
    fn verifies_signed_feed_and_rejects_tampering_or_bad_urls() {
        let valid_sha = "a".repeat(64);
        let payload = FeedPayload {
            arch: "x64".into(),
            items: vec![
                FeedItem {
                    version: "1.1.0-beta.1".into(),
                    channel: "beta".into(),
                    pub_date: "2026-12-24T00:00:00Z".into(),
                    url: expected_installer_url("1.1.0-beta.1", "x64"),
                    bytes: 42_000_000,
                    sha256: valid_sha.clone(),
                    summary: "测试版预览".into(),
                },
                FeedItem {
                    version: "1.0.1".into(),
                    channel: "stable".into(),
                    pub_date: "2026-12-23T00:00:00Z".into(),
                    url: expected_installer_url("1.0.1", "x64"),
                    bytes: 41_500_000,
                    sha256: valid_sha.clone(),
                    summary: "正式版更新".into(),
                },
            ],
        };

        let (raw, pub_b64) = signed_feed_fixture(&payload);
        let parsed = verify_and_parse_feed_with_key(&raw, "x64", &pub_b64).unwrap();
        assert_eq!(
            select_update(&parsed, "1.0.0", false).map(|i| i.version.as_str()),
            Some("1.0.1")
        );
        assert_eq!(
            select_update(&parsed, "1.0.0", true).map(|i| i.version.as_str()),
            Some("1.1.0-beta.1")
        );
        assert_eq!(select_update(&parsed, "1.0.1", false), None);

        // Tampered payload must fail Ed25519 check
        let tampered = raw.replace("正式版更新", "被篡改");
        assert!(verify_and_parse_feed_with_key(&tampered, "x64", &pub_b64).is_err());

        // Wrong architecture must fail
        assert!(verify_and_parse_feed_with_key(&raw, "arm64", &pub_b64).is_err());

        // Non-whitelisted download URL must fail even if validly signed
        let mut bad_url_payload = payload.clone();
        bad_url_payload.items[0].url = "https://evil.example.com/Folio.exe".into();
        let (bad_raw, bad_pub) = signed_feed_fixture(&bad_url_payload);
        assert!(verify_and_parse_feed_with_key(&bad_raw, "x64", &bad_pub).is_err());
    }

    #[test]
    fn verifies_pinned_production_public_key_decodes() {
        assert!(decode_verifying_key(PUBLIC_ED25519_KEY_B64).is_ok());
    }

    #[test]
    fn verifies_file_sha256_and_installer_args() {
        let dir = std::env::temp_dir().join(format!("folio-updater-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let file = dir.join("setup.exe");
        let content = b"folio-windows-installer-fixture";
        fs::write(&file, content).unwrap();
        let digest = hex_lower(&Sha256::digest(content));

        assert!(verify_file_sha256(&file, &digest, content.len() as u64).is_ok());
        assert!(verify_file_sha256(&file, &digest, 10).is_err());
        assert!(verify_file_sha256(&file, &"0".repeat(64), content.len() as u64).is_err());

        let _ = fs::remove_dir_all(&dir);

        let installed_restart = build_installer_args(
            PendingInstallMode::SilentAndRelaunch,
            Path::new(r"C:\Users\me\AppData\Local\Programs\Folio"),
            true,
        );
        assert!(installed_restart.contains(&"/SILENT".to_owned()));
        assert!(installed_restart.contains(&"/LAUNCHAFTERUPDATE".to_owned()));
        assert!(!installed_restart.iter().any(|a| a.starts_with("/DIR=")));

        let portable_exit = build_installer_args(
            PendingInstallMode::SilentOnExit,
            Path::new(r"D:\Tools\Folio"),
            false,
        );
        assert!(portable_exit.contains(&"/VERYSILENT".to_owned()));
        assert!(!portable_exit.contains(&"/LAUNCHAFTERUPDATE".to_owned()));
        assert!(portable_exit.contains(&r"/DIR=D:\Tools\Folio".to_owned()));
    }
}
