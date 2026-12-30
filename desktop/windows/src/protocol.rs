//! Canonical desktop bridge protocol constants and pure-Rust parsers shared with
//! `desktop/shared/bridge-protocol.json` and `desktop/macos/Sources/NativeBridge.swift`.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
use url::Url;

pub const PROTOCOL_VERSION: u32 = 1;
pub const PLATFORM_NAME: &str = "windows";
pub const VIRTUAL_SPLASH_HOST: &str = "app.folio.local";
pub const RECEIVE_GLOBAL_FN: &str = "__FOLIO_DESKTOP_RECEIVE__";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Web -> Native actions
pub mod action {
    pub const WINDOW_NEW: &str = "window.new";
    pub const WINDOW_START_DRAG: &str = "window.startDrag";
    pub const WINDOW_TOGGLE_ZOOM: &str = "window.toggleZoom";
    pub const WINDOW_TOGGLE_FULLSCREEN: &str = "window.toggleFullscreen";
    pub const WINDOW_MINIMIZE: &str = "window.minimize";
    pub const WINDOW_CLOSE: &str = "window.close";
    pub const WINDOW_SET_THEME: &str = "window.setTheme";
    pub const SHELL_OPEN_EXTERNAL: &str = "shell.openExternal";
    pub const SHELL_OPEN_DATA_DIR: &str = "shell.openDataDir";
    pub const SHELL_OPEN_CONFIG: &str = "shell.openConfig";
    pub const SHELL_OPEN_LOGS: &str = "shell.openLogs";
    pub const APP_PICK_PDFS: &str = "app.pickPdfs";
    pub const RUNTIME_RETRY: &str = "runtime.retry";
    pub const RUNTIME_COPY_COMMAND: &str = "runtime.copyCommand";
    pub const APP_UPDATE: &str = "app.update";
    pub const APP_READY: &str = "app.ready";
}

/// Native -> Web events
pub mod event {
    pub const COMMAND: &str = "command";
    pub const IMPORT_FILES: &str = "import-files";
    pub const UPDATES: &str = "updates";
    pub const WINDOW_STATE: &str = "window-state";
    pub const RUNTIME_STATUS: &str = "runtime-status";
}

#[derive(Debug, Clone, Deserialize)]
pub struct IncomingMessage {
    #[serde(default)]
    pub v: u32,
    pub action: String,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct StartupRequest {
    pub paper_id: Option<String>,
    pub pdf_paths: Vec<PathBuf>,
}

/// Validates Folio paper identifiers (`\A[A-Za-z0-9][A-Za-z0-9_-]{0,81}\z`).
pub fn is_valid_paper_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (1..=82).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// Parses `folio://read/<id>`, `folio://paper/<id>`, or `folio://open?id=<id>`.
pub fn parse_paper_id_from_url(raw: &str) -> Option<String> {
    if raw.contains("..") || raw.contains('\\') || raw.to_ascii_lowercase().contains("%2e") {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if !url.scheme().eq_ignore_ascii_case("folio") {
        return None;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let segments: Vec<&str> = url
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();

    let candidate = if host == "read" || host == "paper" {
        if segments.len() == 1 {
            Some(segments[0].to_owned())
        } else {
            None
        }
    } else if host == "open" || host.is_empty() {
        url.query_pairs()
            .find(|(k, _)| k == "id")
            .map(|(_, v)| v.into_owned())
            .or_else(|| {
                if segments.len() == 2
                    && (segments[0].eq_ignore_ascii_case("read")
                        || segments[0].eq_ignore_ascii_case("paper"))
                {
                    Some(segments[1].to_owned())
                } else {
                    None
                }
            })
    } else {
        None
    }?;

    is_valid_paper_id(&candidate).then_some(candidate)
}

/// Checks whether a URL belongs to the local Folio runtime origin (`http://127.0.0.1:<port>` or `localhost:<port>`).
pub fn is_same_local_origin(raw: &str, expected_port: u16) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "http" {
        return false;
    }
    let host_ok = matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    let port_ok = url.port_or_known_default() == Some(expected_port);
    host_ok && port_ok
}

/// Checks whether a URL is the local instant splash host (`https://app.folio.local/...`).
pub fn is_splash_origin(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    url.scheme() == "https" && url.host_str() == Some(VIRTUAL_SPLASH_HOST)
}

/// Checks whether an external URL is safe to hand off to the OS default browser or mail app.
pub fn is_allowed_external_url(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if url.scheme() == "mailto" {
        return !url.path().trim().is_empty() && url.path().contains('@');
    }
    matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
}

/// Parses command-line arguments (excluding argv[0]) for `folio://` deep links and `.pdf` files.
pub fn parse_startup_args<I, S>(args: I) -> StartupRequest
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut req = StartupRequest::default();
    for raw in args {
        let s = raw.as_ref().trim();
        if s.is_empty() {
            continue;
        }
        if let Some(id) = parse_paper_id_from_url(s) {
            req.paper_id = Some(id);
        } else if s.len() > 4 && s[s.len() - 4..].eq_ignore_ascii_case(".pdf") {
            req.pdf_paths.push(PathBuf::from(s));
        }
    }
    req
}

/// Parses `FOLIO_PORT` from a `reader.env` file content, defaulting to 17321.
pub fn parse_env_port(content: &str) -> u16 {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=')
            && k.trim() == "FOLIO_PORT"
        {
            let val = v.trim().trim_matches(['"', '\'']);
            if let Ok(port) = val.parse::<u16>()
                && port > 0
            {
                return port;
            }
        }
    }
    17321
}

/// Builds a JS snippet that delivers a bridge envelope to `window.__FOLIO_DESKTOP_RECEIVE__`.
pub fn envelope_script(event_name: &str, payload: Value) -> String {
    let envelope = json!({
        "v": PROTOCOL_VERSION,
        "event": event_name,
        "payload": payload,
    });
    let serialized = serde_json::to_string(&envelope).unwrap_or_else(|_| "{}".into());
    format!("window.{RECEIVE_GLOBAL_FN} && window.{RECEIVE_GLOBAL_FN}({serialized});")
}

/// Builds the JS payload injected before document creation to set platform attributes cleanly.
pub fn bootstrap_script(maximized: bool, dark: bool) -> String {
    let version = serde_json::to_string(APP_VERSION).unwrap_or_else(|_| "\"1.0.6\"".into());
    let max_str = if maximized { "true" } else { "false" };
    let theme_hint = if dark { "dark" } else { "light" };
    format!(
        r#"(function() {{
  try {{
    window.__FOLIO_DESKTOP_META__ = {{
      platform: "{PLATFORM_NAME}",
      version: {version},
      protocolVersion: {PROTOCOL_VERSION}
    }};
    var apply = function() {{
      var root = document.documentElement;
      if (!root) return false;
      root.dataset.desktopPlatform = "{PLATFORM_NAME}";
      root.dataset.desktopFullscreen = "false";
      root.dataset.desktopFocused = "true";
      root.dataset.desktopMaximized = "{max_str}";
      root.dataset.desktopSystemTheme = "{theme_hint}";
      return true;
    }};
    if (!apply()) {{
      var obs = new MutationObserver(function() {{
        if (apply()) obs.disconnect();
      }});
      obs.observe(document, {{ childList: true }});
      document.addEventListener("DOMContentLoaded", function() {{
        apply();
        obs.disconnect();
      }}, {{ once: true }});
    }}
  }} catch (_) {{}}
}})();"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_paper_ids_and_deep_links() {
        assert!(is_valid_paper_id("xlj-2"));
        assert!(is_valid_paper_id("paper_2026-01"));
        assert!(!is_valid_paper_id(""));
        assert!(!is_valid_paper_id("../escape"));
        assert!(!is_valid_paper_id("-bad"));

        assert_eq!(
            parse_paper_id_from_url("folio://read/xlj-42"),
            Some("xlj-42".into())
        );
        assert_eq!(
            parse_paper_id_from_url("folio://paper/my_doc-1"),
            Some("my_doc-1".into())
        );
        assert_eq!(
            parse_paper_id_from_url("folio://open?id=abc-123"),
            Some("abc-123".into())
        );
        assert_eq!(parse_paper_id_from_url("folio://read/../secret"), None);
        assert_eq!(parse_paper_id_from_url("https://example.com/read/1"), None);
    }

    #[test]
    fn checks_origins_and_startup_args() {
        assert!(is_same_local_origin(
            "http://127.0.0.1:17321/#read/1",
            17321
        ));
        assert!(is_same_local_origin("http://localhost:17321/", 17321));
        assert!(!is_same_local_origin("http://127.0.0.1:8080/", 17321));
        assert!(!is_same_local_origin("https://127.0.0.1:17321/", 17321));
        assert!(is_splash_origin("https://app.folio.local/index.html"));
        assert!(!is_splash_origin("http://app.folio.local/index.html"));
        assert!(is_allowed_external_url("https://arxiv.org/abs/2405.12497"));
        assert!(is_allowed_external_url("mailto:author@university.edu"));
        assert!(!is_allowed_external_url("mailto:"));
        assert!(!is_allowed_external_url("mailto:not-an-email"));
        assert!(!is_allowed_external_url("file:///C:/Windows/win.ini"));
        assert!(!is_allowed_external_url("javascript:alert(1)"));

        let req = parse_startup_args([
            "C:\\Papers\\bert.PDF",
            "--unknown",
            "folio://read/xlj-7",
            "notes.txt",
        ]);
        assert_eq!(req.paper_id.as_deref(), Some("xlj-7"));
        assert_eq!(req.pdf_paths, vec![PathBuf::from("C:\\Papers\\bert.PDF")]);
    }

    #[test]
    fn parses_reader_env_port() {
        assert_eq!(parse_env_port("FOLIO_PORT=17400\n"), 17400);
        assert_eq!(
            parse_env_port("# FOLIO_PORT=9999\nFOLIO_PORT=\"18000\""),
            18000
        );
        assert_eq!(parse_env_port("FOLIO_PORT=0"), 17321);
        assert_eq!(parse_env_port(""), 17321);
    }
}
