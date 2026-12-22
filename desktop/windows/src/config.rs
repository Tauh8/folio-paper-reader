//! Application configuration, Windows data directory (`%LOCALAPPDATA%\Folio`),
//! runtime discovery, and window bounds persistence.

use crate::protocol;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

pub const MIN_WINDOW_WIDTH_DIP: i32 = 560;
pub const MIN_WINDOW_HEIGHT_DIP: i32 = 460;
pub const DEFAULT_WINDOW_WIDTH_DIP: i32 = 1360;
pub const DEFAULT_WINDOW_HEIGHT_DIP: i32 = 860;

#[derive(Debug, Clone)]
pub struct RuntimeCandidate {
    pub root_dir: PathBuf,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedWindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub home_dir: PathBuf,
    pub env_file: PathBuf,
    pub logs_dir: PathBuf,
    pub runtime_log: PathBuf,
    pub webview_data_dir: PathBuf,
    pub updates_dir: PathBuf,
    pub updater_prefs_file: PathBuf,
    pub window_bounds_file: PathBuf,
    pub exe_dir: PathBuf,
}

impl AppConfig {
    pub fn load() -> Self {
        let exe_dir = env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

        let home_dir = resolve_home_dir();
        let env_file = home_dir.join("reader.env");
        let logs_dir = home_dir.join("logs");
        let runtime_log = logs_dir.join("desktop-runtime.log");
        let webview_data_dir = home_dir.join("WebView2");
        let updates_dir = home_dir.join("updates");
        let updater_prefs_file = home_dir.join("state").join("updater.json");
        let window_bounds_file = home_dir.join("state").join("window-bounds.json");

        Self {
            home_dir,
            env_file,
            logs_dir,
            runtime_log,
            webview_data_dir,
            updates_dir,
            updater_prefs_file,
            window_bounds_file,
            exe_dir,
        }
    }

    pub fn web_port(&self) -> u16 {
        if let Ok(raw) = env::var("FOLIO_PORT")
            && let Ok(port) = raw.trim().parse::<u16>()
            && port > 0
        {
            return port;
        }
        fs::read_to_string(&self.env_file)
            .map(|content| protocol::parse_env_port(&content))
            .unwrap_or(17321)
    }

    pub fn web_url(&self, port: u16) -> String {
        format!("http://127.0.0.1:{port}/")
    }

    pub fn ensure_data_directories(&self) {
        for dir in [
            &self.home_dir,
            &self.home_dir.join("library"),
            &self.home_dir.join("state"),
            &self.logs_dir,
            &self.webview_data_dir,
            &self.updates_dir,
        ] {
            let _ = fs::create_dir_all(dir);
        }
    }

    pub fn ensure_default_env_file(&self) {
        self.ensure_data_directories();
        if !self.env_file.exists() {
            let fallback = concat!(
                "FOLIO_PORT=17321\n",
                "DEEPSEEK_API_KEY=\n",
                "READER_ASSISTANT_MODEL=deepseek-flash\n",
                "READER_DESKTOP=1\n"
            );
            let _ = fs::write(&self.env_file, fallback);
        }
    }

    pub fn splash_dir(&self) -> PathBuf {
        let bundled = self.exe_dir.join("web");
        if bundled.join("index.html").is_file() {
            return bundled;
        }
        // Development fallback when launched directly from desktop/windows/target/...
        for ancestor in self.exe_dir.ancestors() {
            let candidate = ancestor.join("shared").join("splash");
            if candidate.join("index.html").is_file() {
                return candidate;
            }
            let repo_candidate = ancestor.join("desktop").join("shared").join("splash");
            if repo_candidate.join("index.html").is_file() {
                return repo_candidate;
            }
        }
        bundled
    }

    pub fn discover_runtime(&self) -> Option<RuntimeCandidate> {
        // 1. Self-contained runtime staged right beside Folio.exe
        if let Some(root) = built_runtime(&self.exe_dir.join("runtime")) {
            return Some(RuntimeCandidate {
                root_dir: root,
                label: "内置运行时".into(),
            });
        }

        // 2. Explicit developer override
        if let Ok(override_root) = env::var("FOLIO_APP_ROOT")
            && !override_root.trim().is_empty()
            && let Some(root) = built_runtime(&PathBuf::from(override_root.trim()))
        {
            return Some(RuntimeCandidate {
                root_dir: root,
                label: "工作区 (FOLIO_APP_ROOT)".into(),
            });
        }

        // 3. Local repository build directory (desktop/build/runtime)
        for ancestor in self.exe_dir.ancestors().take(6) {
            if let Some(root) = built_runtime(ancestor) {
                return Some(RuntimeCandidate {
                    root_dir: root,
                    label: "本地构建工作区".into(),
                });
            }
        }

        None
    }

    pub fn load_window_bounds(&self) -> Option<SavedWindowBounds> {
        let data = fs::read_to_string(&self.window_bounds_file).ok()?;
        let bounds: SavedWindowBounds = serde_json::from_str(&data).ok()?;
        if bounds.width >= MIN_WINDOW_WIDTH_DIP && bounds.height >= MIN_WINDOW_HEIGHT_DIP {
            Some(bounds)
        } else {
            None
        }
    }

    pub fn save_window_bounds(&self, bounds: &SavedWindowBounds) {
        if let Some(parent) = self.window_bounds_file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(bounds) {
            let _ = fs::write(&self.window_bounds_file, json);
        }
    }
}

fn resolve_home_dir() -> PathBuf {
    if let Some(custom) = env::var_os("FOLIO_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(custom);
    }
    if let Some(local) = env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(local).join("Folio");
    }
    if let Some(profile) = env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
        return PathBuf::from(profile)
            .join("AppData")
            .join("Local")
            .join("Folio");
    }
    PathBuf::from(env::var_os("HOME").unwrap_or_else(|| ".".into())).join(".local/share/folio")
}

fn built_runtime(dir: &Path) -> Option<PathBuf> {
    let candidates = [
        dir.to_path_buf(),
        dir.join("runtime"),
        dir.join("desktop").join("build").join("runtime"),
    ];
    candidates.into_iter().find(|root| {
        root.join("bin").join("folio.exe").is_file()
            && root.join("lib").join("pdfium.dll").is_file()
            && root.join("client").join("index.html").is_file()
    })
}
