//! Folio desktop server. The native shell owns this one loopback listener.
mod appearance;
mod context;
mod filing;
mod fulltext;
mod harness;
mod library;
mod marks;
mod model;
mod pdf;
mod research;
mod retrieval;
mod roadmap;
mod scholar;
mod search;
mod skill;
mod workspace;

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env, fs,
    io::Write,
    path::{Path as FilePath, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug)]
struct Error(u16, String);
type Result<T> = std::result::Result<T, Error>;
fn err(code: u16, msg: impl Into<String>) -> Error {
    Error(code, msg.into())
}
fn bad(msg: impl Into<String>) -> Error {
    err(422, msg)
}
fn missing() -> Error {
    err(404, "找不到该文献或资源")
}
fn string(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().trim().to_owned()
}
fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        err(500, "文件访问失败，请检查读写权限和可用空间")
    }
}
impl From<lopdf::Error> for Error {
    fn from(_: lopdf::Error) -> Self {
        bad("此 PDF 无法安全解析或写入")
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            StatusCode::from_u16(self.0).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            Json(json!({"error":self.1})),
        )
            .into_response()
    }
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| err(500, "后台任务未能完成"))?
}
pub(crate) fn clean_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{rest}"));
            }
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(rest);
            }
        }
    }
    path
}
pub(crate) fn persist_file(file: NamedTempFile, path: &FilePath) -> Result<()> {
    #[cfg(windows)]
    {
        let mut file = file;
        for attempt in 0..8 {
            match file.persist(path) {
                Ok(_) => return Ok(()),
                Err(e)
                    if attempt < 7
                        && (e.error.kind() == std::io::ErrorKind::PermissionDenied
                            || matches!(e.error.raw_os_error(), Some(5 | 32))) =>
                {
                    file = e.file;
                    std::thread::sleep(Duration::from_millis(20 * (attempt + 1)));
                }
                Err(e) => return Err(e.error.into()),
            }
        }
        unreachable!()
    }
    #[cfg(not(windows))]
    {
        file.persist(path).map_err(|e| e.error)?;
        Ok(())
    }
}
fn atomic(path: &FilePath, bytes: &[u8]) -> Result<()> {
    let mut file = NamedTempFile::new_in(path.parent().ok_or_else(missing)?)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    persist_file(file, path)
}
struct Runtime {
    storage: std::sync::RwLock<()>,
    backing: std::sync::atomic::AtomicBool,
    backup_error: Mutex<Option<String>>,
    lib: PathBuf,
    state: PathBuf,
    source: Option<PathBuf>,
    desktop: bool,
    port: u16,
    http: reqwest::Client,
    service_token: Option<String>,
    default: model::Profile,
    profile: Mutex<model::Profile>,
    runs: Mutex<harness::Runs>,
    jobs: Mutex<HashMap<Uuid, CancellationToken>>,
    ocr: tokio::sync::Semaphore,
}
type App = Arc<Runtime>;
fn config(path: &FilePath) -> Result<impl Fn(&str) -> Option<String> + use<>> {
    if !path.exists() {
        let data = format!(
            "FOLIO_PORT=17321\nREADER_DESKTOP=1\nREADER_SERVICE_TOKEN={}\nREADER_SERVICE_URL=http://127.0.0.1:17322\nDEEPSEEK_API_KEY=\nREADER_ASSISTANT_MODEL=deepseek-flash\n",
            Uuid::new_v4()
        );
        atomic(path, data.as_bytes())?;
    }
    let mut opts = HashMap::new();
    for line in fs::read_to_string(path)?.lines() {
        if let Some((k, v)) = line.trim().split_once('=') {
            opts.insert(
                k.trim().to_owned(),
                v.trim().trim_matches(['"', '\'']).to_owned(),
            );
        }
    }
    Ok(move |k: &str| {
        env::var(k)
            .ok()
            .or_else(|| opts.get(k).cloned())
            .filter(|v| !v.is_empty())
    })
}
async fn guard(State(app): State<App>, request: Request, next: Next) -> Result<Response> {
    let h = request.headers();
    let host = h
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let path = request.uri().path();
    if let Some(token) = h.get("x-reader-token")
        && app
            .service_token
            .as_deref()
            .is_none_or(|expected| token.as_bytes() != expected.as_bytes())
    {
        return Err(err(403, "文献服务令牌无效"));
    }
    if !(host == format!("127.0.0.1:{}", app.port) || host == format!("localhost:{}", app.port))
        || h.get(header::ORIGIN)
            .is_some_and(|s| s != format!("http://{host}").as_str())
        || h.get("sec-fetch-site").is_some_and(|v| v == "cross-site")
    {
        return Err(err(403, "仅允许本机同源访问"));
    }
    if !matches!(request.method().as_str(), "GET" | "HEAD") {
        if path.starts_with("/api/library/") && h.get("x-reader-action").is_none_or(|s| s != "1") {
            return Err(err(403, "缺少文献操作标识"));
        }
        if path.starts_with("/api/reader/")
            && !h
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|s| s.starts_with("application/json"))
        {
            return Err(err(415, "需要 JSON 请求"));
        }
    }
    let api = path.starts_with("/api/");
    let mut response = next.run(request).await;
    if api {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    }
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response
        .headers_mut()
        .insert(header::X_FRAME_OPTIONS, "SAMEORIGIN".parse().unwrap());
    Ok(response)
}
fn routes(app: App, web: PathBuf) -> Router {
    let library = Router::new()
        .route("/catalog", get(library::catalog))
        .route("/search", post(search::run))
        .route("/research", post(research::run))
        .route("/organize", post(filing::suggest))
        .route("/research/{id}/stop", post(roadmap::stop))
        .route("/usage", post(research::usage))
        .route(
            "/workspace",
            post(workspace::workspace).layer(DefaultBodyLimit::max(48 * 1024 * 1024)),
        )
        .route("/backups", post(workspace::backups))
        .route("/papers/{pid}/file", get(library::file))
        .route("/papers/{pid}/location", get(library::location))
        .route(
            "/papers/{pid}/import",
            post(library::upload).layer(DefaultBodyLimit::max(256 * 1024 * 1024)),
        )
        .route("/papers/{pid}/desktop/{action}", post(library::desktop))
        .route("/papers/{pid}/ocr/{page}", post(pdf::ocr))
        .route("/papers/{pid}/marks", get(marks::list).post(marks::batch))
        .route(
            "/papers/{pid}/marks/{id}",
            put(marks::save).delete(marks::remove),
        )
        .route("/papers/{pid}/chat", post(harness::start))
        .route("/papers/{pid}/chat/{run}", get(harness::resume))
        .route("/papers/{pid}/chat/{run}/stop", post(harness::stop))
        .route(
            "/papers/{pid}/translation",
            get(fulltext::get_doc)
                .put(fulltext::save_doc)
                .delete(fulltext::clear_doc)
                .layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route(
            "/papers/{pid}/translation/assets/{name}",
            get(fulltext::get_asset)
                .put(fulltext::put_asset)
                .layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/papers/{pid}/translation/export", get(fulltext::export))
        .route(
            "/easyscholar/config",
            get(scholar::get_config).post(scholar::set_config),
        )
        .route("/easyscholar/lookup", post(scholar::lookup))
        .route(
            "/roadmap",
            post(roadmap::run).layer(DefaultBodyLimit::max(12 * 1024 * 1024)),
        )
        .route("/roadmap/{id}/stop", post(roadmap::stop))
        .nest("/skill", skill::routes());
    Router::new()
        .route(
            "/api/health",
            get(|| async {
                Json(json!({"backend":"folio-rust","version":env!("CARGO_PKG_VERSION")}))
            }),
        )
        .nest("/api/library", library)
        .route(
            "/api/reader/connections",
            get(model::connections).post(model::connection),
        )
        .route("/api/reader/source", get(model::source).post(model::save))
        .route(
            "/api/reader/{action}",
            post(model::reader).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route("/api/papers/{id}", get(library::seed))
        .route("/local-library/{dir}/{name}", get(library::local))
        .fallback_service(tower_http::services::ServeDir::new(web))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}
#[tokio::main]
async fn main() -> Result<()> {
    let binary = env::current_exe()?;
    let root = env::var_os("FOLIO_RUNTIME_ROOT")
        .map(PathBuf::from)
        .or_else(|| {
            binary
                .parent()?
                .parent()
                .filter(|d| d.join("client/index.html").exists())
                .map(FilePath::to_owned)
        })
        .unwrap_or(env::current_dir()?);
    let home = env::var_os("FOLIO_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            #[cfg(windows)]
            {
                if let Some(local) = env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
                    return PathBuf::from(local).join("Folio");
                }
                PathBuf::from(
                    env::var_os("USERPROFILE")
                        .or_else(|| env::var_os("HOME"))
                        .expect("LOCALAPPDATA or USERPROFILE"),
                )
                .join("AppData")
                .join("Local")
                .join("Folio")
            }
            #[cfg(not(windows))]
            {
                PathBuf::from(env::var_os("HOME").expect("HOME")).join(".local/share/folio")
            }
        });
    fs::create_dir_all(&home)?;
    let cfg = config(&home.join("reader.env"))?;
    let lib = cfg("READER_LIBRARY")
        .map(PathBuf::from)
        .unwrap_or(home.join("library"));
    let state = cfg("READER_STATE")
        .map(PathBuf::from)
        .unwrap_or(home.join("state"));
    for dir in [
        lib.join("uploads"),
        lib.join("papers"),
        state.join("originals"),
        state.join("cards"),
        state.join("translations"),
    ] {
        fs::create_dir_all(dir)?;
    }
    let port = cfg("FOLIO_PORT")
        .unwrap_or("17321".into())
        .parse::<u16>()
        .ok()
        .filter(|p| *p > 0)
        .ok_or_else(|| bad("端口无效"))?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|_| err(500, "本机服务端口已占用"))?;
    let web = cfg("FOLIO_WEB_ROOT").map(PathBuf::from).unwrap_or_else(|| {
        if root.join("client/index.html").is_file() {
            root.join("client")
        } else {
            root.join("desktop/build/client")
        }
    });
    pdf::init(cfg("FOLIO_PDFIUM").map(PathBuf::from).unwrap_or_else(|| {
        root.join("lib")
            .join(pdfium_render::prelude::Pdfium::pdfium_platform_library_name())
    }))?;
    // A bad model URL or damaged model settings must not block offline reading.
    let disabled = || {
        eprintln!("模型配置无效，已禁用模型调用，请在设置中重新配置");
        model::Profile::disabled()
    };
    let default = model::Profile::config(&cfg).unwrap_or_else(|_| disabled());
    let active = model::Profile::load(&state, &default).unwrap_or_else(|_| disabled());
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| err(500, "初始化 HTTPS 失败"))?;
    let app = Arc::new(Runtime {
        storage: Default::default(),
        backing: Default::default(),
        backup_error: Default::default(),
        lib: clean_path(lib.canonicalize()?),
        state,
        source: cfg("READER_IMPORT_SOURCE").map(PathBuf::from),
        desktop: cfg("READER_DESKTOP").as_deref() == Some("1"),
        port,
        http,
        service_token: cfg("READER_SERVICE_TOKEN"),
        default,
        profile: Mutex::new(active),
        runs: Mutex::default(),
        jobs: Mutex::default(),
        ocr: tokio::sync::Semaphore::new(2),
    });
    let prune = Arc::downgrade(&app);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let Some(app) = prune.upgrade() else { break };
            app.runs.lock().unwrap().prune();
        }
    });
    println!("Folio Rust • http://127.0.0.1:{port}");
    axum::serve(listener, routes(app, web)).await?;
    Ok(())
}
