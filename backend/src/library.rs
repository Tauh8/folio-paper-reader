use super::*;
use axum::extract::Query;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};

pub fn imported(pid: &str) -> Option<&str> {
    pid.strip_prefix("xlj-")
        .filter(|s| !s.is_empty() && s.len() <= 78 && s.bytes().all(|c| c.is_ascii_digit()))
}
impl Runtime {
    pub fn paper(&self, pid: &str, existing: bool) -> Result<PathBuf> {
        let path = if let Some(number) = imported(pid) {
            self.lib.join("papers").join(format!("{number}.pdf"))
        } else if pid.len() <= 81
            && pid
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && pid
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            self.lib.join("uploads").join(format!("{pid}.pdf"))
        } else {
            return Err(missing());
        };
        if path.is_symlink() || path.parent().unwrap().is_symlink() {
            return Err(err(403, "文件位置无效"));
        }
        if existing && !path.is_file() {
            return Err(missing());
        }
        Ok(path)
    }
    pub fn original(&self, pid: &str) -> PathBuf {
        self.state.join("originals").join(format!("{pid}.pdf"))
    }
    pub fn source_path(&self, pid: &str) -> Option<PathBuf> {
        let path = self
            .source
            .as_ref()?
            .join(format!("{}.pdf", imported(pid)?));
        if !self.desktop || !path.is_file() || path.is_symlink() {
            return None;
        }
        let current = self.paper(pid, true).ok()?;
        (clean_path(path.canonicalize().ok()?) != current).then_some(path)
    }
    pub fn file_location(&self, pid: &str) -> Value {
        let desktop = self.desktop.then_some(match env::consts::OS {
            "macos" => "Darwin",
            "windows" => "Windows",
            _ => "Linux",
        });
        json!({"desktop":desktop, "source":self.source_path(pid).is_some()})
    }
    pub fn lock(&self, key: &str) -> Result<File> {
        let path = self.state.join(format!("{key}.lock"));
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Err(fs::TryLockError::WouldBlock) => {
                    return Err(err(409, "文献正在其他窗口保存，请稍后重试"));
                }
                Err(fs::TryLockError::Error(e)) => return Err(e.into()),
            }
        }
    }
    pub fn catalog(&self) -> Result<Value> {
        let path = self.lib.join("catalog.json");
        if path.is_symlink() {
            return Err(err(403, "目录文件位置无效"));
        }
        if !path.exists() {
            return Ok(json!({"folders":[],"papers":[]}));
        }
        serde_json::from_slice::<Value>(&fs::read(path)?)
            .ok()
            .filter(|v| v["papers"].is_array() && v["folders"].is_array())
            .ok_or_else(|| bad("目录文件损坏，已中止操作"))
    }
}
pub fn version(path: &FilePath) -> Result<String> {
    Ok(path
        .metadata()?
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string())
}
pub fn digest(path: &FilePath) -> Result<String> {
    let mut hash = Sha256::new();
    std::io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}
pub async fn catalog(State(app): State<App>) -> Result<Json<Value>> {
    blocking(move || app.catalog().map(Json)).await
}
// File menus only need to know which actions are available. Never parse
// the PDF, load annotations or expose local paths to show this menu.
pub async fn location(State(app): State<App>, Path(pid): Path<String>) -> Result<Json<Value>> {
    blocking(move || {
        app.paper(&pid, true)?;
        Ok(Json(app.file_location(&pid)))
    })
    .await
}
async fn serve(path: PathBuf, request: Request, download: bool) -> Result<Response> {
    let mut res = tower_http::services::ServeFile::new(&path)
        .try_call(request)
        .await?
        .into_response();
    if download {
        let name = path.file_name().unwrap().to_string_lossy();
        res.headers_mut().insert(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}\"").parse().unwrap(),
        );
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    Ok(res)
}
pub async fn file(
    State(app): State<App>,
    Path(pid): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    request: Request,
) -> Result<Response> {
    serve(
        app.paper(&pid, true)?,
        request,
        q.get("download").is_some_and(|s| s == "1" || s == "true"),
    )
    .await
}
pub async fn local(
    State(app): State<App>,
    Path((dir, name)): Path<(String, String)>,
    request: Request,
) -> Result<Response> {
    let ext = match dir.as_str() {
        "papers" => ".pdf",
        "layout-v1" => ".json",
        _ => return Err(missing()),
    };
    let num = name
        .strip_suffix(ext)
        .filter(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        .ok_or_else(missing)?;
    let path = app.lib.join(dir).join(format!("{num}{ext}"));
    if path.is_symlink() || path.parent().unwrap().is_symlink() {
        return Err(missing());
    }
    serve(path, request, false).await
}
pub async fn seed(State(app): State<App>, Path(pid): Path<String>) -> Result<Response> {
    let papers: Vec<Value> =
        serde_json::from_str(include_str!("../../app/desk/papers.json")).unwrap();
    let url = papers
        .iter()
        .find(|p| p["id"] == pid)
        .map(|p| string(p, "pdfUrl"))
        .filter(|s| s.starts_with("https://arxiv.org/pdf/"))
        .ok_or_else(missing)?;
    let resp = app
        .http
        .get(url)
        .send()
        .await
        .map_err(|_| err(502, "无法获取论文"))?;
    if !resp.status().is_success() {
        return Err(err(502, "无法获取论文"));
    }
    Ok((
        [(header::CONTENT_TYPE, "application/pdf")],
        Body::from_stream(resp.bytes_stream()),
    )
        .into_response())
}
pub async fn upload(
    State(app): State<App>,
    Path(pid): Path<String>,
    Query(fields): Query<HashMap<String, String>>,
    request: Request,
) -> Result<Json<Value>> {
    let dest = app.paper(&pid, false)?;
    if imported(&pid).is_some() {
        return Err(err(409, "已有文献使用库内文件"));
    }
    let tmp = NamedTempFile::new_in(dest.parent().unwrap())?;
    let mut f = tokio::fs::File::from_std(tmp.reopen()?);
    let mut stream = request.into_body().into_data_stream();
    let mut size = 0;
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| bad("PDF 上传未完成"))?;
        size += chunk.len();
        if size > 256 * 1024 * 1024 {
            return Err(err(413, "PDF 超过 256 MB"));
        }
        f.write_all(&chunk).await?;
    }
    f.sync_all().await?;
    drop(f);
    blocking(move || {
        if fields.get("register").is_some_and(|x| x == "1") {
            return skill::register(
                &app,
                tmp,
                json!({"folder":fields.get("folder"),"manual":true}),
                String::new(),
                fields.get("stem").cloned().unwrap_or_default(),
            );
        }
        pdf::inspect(tmp.path())?;
        let _gate = app.storage.read().unwrap();
        let _lock = app.lock(&pid)?;
        let path = app.paper(&pid, false)?;
        if path.exists() {
            let hash = digest(tmp.path())?;
            let backup = app.original(&pid);
            if digest(&path)? != hash && (!backup.is_file() || digest(&backup)? != hash) {
                return Err(err(409, "此文献标识已有不同的 PDF"));
            }
        } else {
            tmp.persist_noclobber(path).map_err(|e| e.error)?;
        }
        Ok(Json(json!({"ok":true})))
    })
    .await
}
pub async fn desktop(
    State(app): State<App>,
    Path((pid, action)): Path<(String, String)>,
) -> Result<Json<Value>> {
    if !app.desktop || !matches!(action.as_str(), "open" | "source" | "reveal") {
        return Err(missing());
    }
    let path = clean_path(if action == "source" {
        app.source_path(&pid).ok_or_else(missing)?
    } else {
        app.paper(&pid, true)?
    });
    let reveal = action == "reveal";
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut cmd = tokio::process::Command::new("/usr/bin/open");
        if reveal {
            cmd.arg("-R");
        }
        cmd.arg(path);
        cmd
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut cmd = tokio::process::Command::new("explorer.exe");
        if reveal {
            let raw = path.to_string_lossy();
            if raw.contains('"') {
                return Err(bad("文件路径包含非法字符"));
            }
            cmd.raw_arg(format!("/select,\"{raw}\""));
        } else {
            cmd.arg(&path);
        }
        cmd
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut cmd = {
        let mut cmd = tokio::process::Command::new("xdg-open");
        cmd.arg(if reveal {
            path.parent().unwrap()
        } else {
            &path
        });
        cmd
    };
    cmd.spawn()?;
    Ok(Json(json!({"ok":true})))
}
