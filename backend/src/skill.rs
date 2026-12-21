//! Local library management API for user-installed Folio skills. Never exposed
//! in the paper agent's tool registry.
use super::*;
use axum::{extract::Query, routing::patch};
use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;
const NAME: &str = "folio-paper-manager";
const SKILL: &str = include_str!("../../skills/folio-paper-manager/SKILL.md");
const LIMIT: u64 = 256 * 1024 * 1024;
const TARGETS: [(&str, &str, &str); 5] = [
    ("claude", "Claude Code", ".claude"),
    ("codex", "Codex", ".codex"),
    ("gemini", "Gemini / Antigravity", ".gemini/config"),
    ("cursor", "Cursor", ".cursor"),
    ("agents", "通用 Agent Skills", ".agents"),
];
pub fn routes() -> Router<App> {
    Router::new()
        .route("/info", get(info))
        .route("/package", get(package))
        .route("/install", post(install))
        .route("/folders", get(folders).post(create))
        .route("/papers", get(papers))
        .route("/papers/import-local", post(local))
        .route("/papers/import-url", post(url_import))
        .route("/papers/batch-organize", post(batch))
        .route("/papers/{pid}", patch(update))
}
fn home() -> Result<PathBuf> {
    PathBuf::from(
        env::var_os("HOME")
            .or_else(|| env::var_os("USERPROFILE"))
            .ok_or_else(missing)?,
    )
    .canonicalize()
    .map(clean_path)
    .map_err(Into::into)
}
fn targets() -> Result<Vec<Value>> {
    let root = home()?;
    Ok(TARGETS.iter().map(|(id,label,dir)|{
        let rel=format!("{dir}/skills/{NAME}/SKILL.md");
        let path=root.join(&rel);
        json!({"id":id,"label":label,"displayPath":format!("~/{rel}"),"path":path,"installed":path.is_file()})
    }).collect())
}
fn markdown(app: &App) -> String {
    SKILL.replace("127.0.0.1:17321", &format!("127.0.0.1:{}", app.port))
}
async fn info(State(app): State<App>) -> Result<Json<Value>> {
    let c = app.catalog()?;
    Ok(Json(
        json!({"ok":true,"skillName":NAME,"baseUrl":format!("http://127.0.0.1:{}",app.port),"libraryPath":app.lib,"paperCount":c["papers"].as_array().unwrap().len(),"folderCount":c["folders"].as_array().unwrap().len(),"targets":targets()?,"skillMarkdown":markdown(&app)}),
    ))
}
async fn package(State(app): State<App>) -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/markdown; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"SKILL.md\"",
            ),
        ],
        markdown(&app),
    )
}
async fn install(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let target = string(&v, "target");
    let (_, _, base) = TARGETS
        .iter()
        .find(|t| t.0 == target)
        .ok_or_else(|| bad("不支持的安装位置"))?;
    let mut path = home()?;
    for part in base.split('/').chain(["skills", NAME]) {
        path.push(part);
        if path.is_symlink() {
            return Err(err(403, "目标路径无效"));
        }
        if !path.exists() {
            fs::create_dir(&path)?
        }
    }
    path.push("SKILL.md");
    atomic(&path, markdown(&app).as_bytes())?;
    Ok(Json(
        json!({"ok":true,"target":target,"path":path,"targets":targets()?}),
    ))
}
fn normalize(s: &str) -> String {
    s.split('/')
        .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" / ")
}
fn ensure(c: &mut Value, name: &str) {
    let mut parts = vec![];
    let folders = c["folders"].as_array_mut().unwrap();
    for part in name.split(" / ").filter(|s| !s.is_empty()) {
        parts.push(part);
        let f = json!(parts.join(" / "));
        if !folders.contains(&f) {
            folders.push(f)
        }
    }
}
fn within(p: &Value, folder: &str) -> bool {
    folder.is_empty()
        || p["folder"] == folder
        || string(p, "folder").starts_with(&format!("{folder} / "))
}
fn mutate(app: &App, apply: impl FnOnce(&mut Value) -> Result<Value>) -> Result<Json<Value>> {
    let _gate = app.storage.read().unwrap();
    let _lock = app.lock("catalog")?;
    let mut c = app.catalog()?;
    let result = apply(&mut c)?;
    atomic(
        &app.lib.join("catalog.json"),
        &serde_json::to_vec_pretty(&c).unwrap(),
    )?;
    Ok(Json(result))
}
async fn folders(State(app): State<App>) -> Result<Json<Value>> {
    let c = app.catalog()?;
    let papers = c["papers"].as_array().unwrap();
    let items:Vec<_>=c["folders"].as_array().unwrap().iter().filter_map(Value::as_str).map(|f|{
        json!({"folder":f,"directCount":papers.iter().filter(|p|p["folder"]==f).count(),"totalCount":papers.iter().filter(|p|within(p,f)).count()})
    }).collect();
    Ok(Json(json!({"ok":true,"folders":items})))
}
async fn create(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    blocking(move||mutate(&app,|c|{
        let before=c["folders"].as_array().unwrap().len();
        for name in v["folders"].as_array().ok_or_else(||bad("需要文件夹列表"))?.iter().filter_map(Value::as_str){ensure(c,&normalize(name))}
        Ok(json!({"ok":true,"created":&c["folders"].as_array().unwrap()[before..],"folders":c["folders"]}))
    })).await
}
async fn papers(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    let f = normalize(query.get("folder").map_or("", String::as_str));
    let q = query
        .get("q")
        .cloned()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let limit = query
        .get("limit")
        .map_or(Some(100), |v| v.parse::<usize>().ok())
        .filter(|n| (1..=500).contains(n))
        .ok_or_else(|| bad("limit 应为 1 到 500"))?;
    let c = app.catalog()?;
    let found: Vec<_> = c["papers"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| {
            within(p, &f)
                && (q.is_empty()
                    || [
                        "title",
                        "translatedTitle",
                        "authors",
                        "year",
                        "venue",
                        "abstract",
                        "folder",
                    ]
                    .iter()
                    .any(|k| p[k].to_string().to_lowercase().contains(&q)))
        })
        .collect();
    Ok(Json(
        json!({"ok":true,"total":found.len(),"papers":&found[..limit.min(found.len())]}),
    ))
}
fn edit(c: &mut Value, pid: &str, v: &Value) -> Option<Value> {
    let idx = c["papers"]
        .as_array()?
        .iter()
        .position(|p| p["id"] == pid)?;
    let folder = normalize(&string(v, "folder"));
    if !folder.is_empty() {
        ensure(c, &folder);
        c["papers"][idx]["folder"] = json!(folder)
    }
    let p = &mut c["papers"][idx];
    for k in ["title", "translatedTitle", "authors", "venue", "abstract"] {
        if let Some(s) = v[k].as_str() {
            p[k] = json!(s.trim())
        }
    }
    if v["year"].is_i64() {
        p["year"] = v["year"].clone()
    }
    Some(p.clone())
}
async fn update(
    State(app): State<App>,
    Path(pid): Path<String>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    blocking(move || {
        mutate(&app, |c| {
            Ok(json!({"ok":true,"paper":edit(c,&pid,&v).ok_or_else(missing)?}))
        })
    })
    .await
}
async fn batch(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    blocking(move || {
        mutate(&app, |c| {
            let (mut done, mut absent) = (vec![], vec![]);
            for u in v["updates"].as_array().ok_or_else(|| bad("需要更新列表"))? {
                let id = string(u, "id");
                if edit(c, &id, u).is_some() {
                    done.push(id)
                } else {
                    absent.push(id)
                }
            }
            Ok(json!({"ok":true,"updatedCount":done.len(),"updatedIds":done,"missingIds":absent}))
        })
    })
    .await
}
pub(crate) fn register(
    app: &App,
    tmp: NamedTempFile,
    v: Value,
    source: String,
    stem: String,
) -> Result<Json<Value>> {
    let (pages, title, author) = pdf::inspect(tmp.path())?;
    let digest = library::digest(tmp.path())?;
    let size = tmp.as_file().metadata()?.len();
    let manual = v["manual"] == true;
    let mut v = v;
    if let Ok(sample) = pdf::read_page(tmp.path(), 1) {
        let text = string(&sample, "text");
        if string(&v, "doi").is_empty()
            && let Some(m) = regex::Regex::new(r"(?i)\b10\.\d{4,9}/[-._;()/:A-Z0-9]+")
                .unwrap()
                .find(&text)
        {
            v["doi"] = json!(m.as_str().trim_end_matches(['.', ';']));
        }
        if v["year"].as_i64().unwrap_or_default() == 0
            && let Some(c) = regex::Regex::new(
                r"(?i)(?:©|copyright|published|arxiv.{0,60}?)\s*((?:19|20)\d{2})\b",
            )
            .unwrap()
            .captures(&text)
        {
            v["year"] = json!(c[1].parse::<u32>().unwrap_or_default());
        }
    }
    let folder = normalize(&string(&v, "folder"));
    let translated = string(&v, "translatedTitle");
    let mut installed = None;
    let result = mutate(app, |c| {
        if let Some(idx) = c["papers"].as_array().unwrap().iter().position(|p| {
            p["sha256"] == digest
                || !source.is_empty() && p["sourceUrl"] == source
                || manual
                    && p["sha256"].is_null()
                    && app.paper(&string(p, "id"), true).is_ok_and(|path| {
                        path.metadata().is_ok_and(|m| m.len() == size)
                            && library::digest(&path).is_ok_and(|hash| hash == digest)
                    })
        }) {
            if !manual && !folder.is_empty() {
                ensure(c, &folder);
                c["papers"][idx]["folder"] = json!(folder)
            }
            let p = &mut c["papers"][idx];
            if !translated.is_empty() && string(p, "translatedTitle").is_empty() {
                p["translatedTitle"] = json!(translated)
            }
            return Ok(json!({"ok":true,"duplicate":true,"paper":p}));
        }
        let id = format!("ag-{}", &Uuid::new_v4().simple().to_string()[..12]);
        let folder = if folder.is_empty() {
            "未分类".into()
        } else {
            folder
        };
        let title = [
            string(&v, "title"),
            title,
            stem.replace(['_', '-'], " "),
            "未命名文献".into(),
        ]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap();
        let mut paper = json!({"id":id,"title":title,"authors":if string(&v,"authors").is_empty(){author}else{string(&v,"authors")},"venue":string(&v,"venue"),"year":v["year"].as_i64().unwrap_or_default(),"pages":pages,"sourceUrl":source,"pdfUrl":format!("/api/library/papers/{id}/file"),"availability":"local","folder":folder,"outline":[],"sha256":digest});
        for k in ["translatedTitle", "abstract", "doi"] {
            if !string(&v, k).is_empty() {
                paper[k] = json!(string(&v, k))
            }
        }
        ensure(c, &folder);
        c["papers"].as_array_mut().unwrap().insert(0, paper.clone());
        let dest = app.paper(&id, false)?;
        tmp.persist_noclobber(&dest).map_err(|e| e.error)?;
        installed = Some(dest);
        Ok(json!({"ok":true,"duplicate":false,"paper":paper}))
    });
    if result.is_err()
        && let Some(path) = installed
    {
        let _ = fs::remove_file(path);
    }
    result
}
fn temporary(app: &App) -> Result<NamedTempFile> {
    let dir = app.lib.join("uploads");
    if dir.is_symlink() {
        return Err(missing());
    }
    Ok(NamedTempFile::new_in(dir)?)
}
async fn local(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    blocking(move || {
        let raw = string(&v, "path");
        let path = if let Some(p) = raw.strip_prefix("~/") {
            home()?.join(p)
        } else {
            PathBuf::from(raw)
        };
        if !path.is_absolute()
            || !path.is_file()
            || path
                .extension()
                .is_none_or(|s| !s.eq_ignore_ascii_case("pdf"))
        {
            return Err(missing());
        }
        let mut tmp = temporary(&app)?;
        use std::io::Read;
        if std::io::copy(&mut fs::File::open(&path)?.take(LIMIT + 1), &mut tmp)? > LIMIT {
            return Err(err(413, "PDF 过大"));
        }
        let stem = path.file_stem().unwrap().to_string_lossy().into_owned();
        register(&app, tmp, v, String::new(), stem)
    })
    .await
}
#[derive(Deserialize)]
struct Feed {
    entry: Entry,
}
#[derive(Deserialize)]
struct Entry {
    title: String,
    summary: String,
    published: String,
    #[serde(default)]
    author: Vec<Author>,
    doi: Option<String>,
}
#[derive(Deserialize)]
struct Author {
    name: String,
}
async fn arxiv(app: &App, id: &str, v: &mut Value) -> Option<()> {
    let raw = app
        .http
        .get(format!("https://export.arxiv.org/api/query?id_list={id}"))
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?
        .text()
        .await
        .ok()?;
    let entry = quick_xml::de::from_str::<Feed>(&raw).ok()?.entry;
    for (k, value) in [
        ("title", entry.title),
        (
            "authors",
            entry
                .author
                .into_iter()
                .map(|a| a.name)
                .collect::<Vec<_>>()
                .join(", "),
        ),
        ("abstract", entry.summary),
        ("doi", entry.doi.unwrap_or_default()),
    ] {
        if string(v, k).is_empty() {
            v[k] = json!(value.split_whitespace().collect::<Vec<_>>().join(" "))
        }
    }
    if v["year"].as_i64().unwrap_or_default() == 0 {
        v["year"] = json!(entry.published.get(..4)?.parse::<u32>().ok()?)
    }
    Some(())
}
async fn url_import(State(app): State<App>, Json(mut v): Json<Value>) -> Result<Json<Value>> {
    let mut source = string(&v, "url");
    let pattern=regex::Regex::new(r"(?i)^(?:https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$").unwrap();
    let addr = if let Some(m) = pattern.captures(&source) {
        let id = m[1].to_owned();
        source = format!("https://arxiv.org/abs/{id}");
        if string(&v, "venue").is_empty() {
            v["venue"] = json!("arXiv")
        }
        arxiv(&app, &id, &mut v).await;
        format!("https://arxiv.org/pdf/{id}")
    } else {
        source.clone()
    };
    let mut url = url::Url::parse(&addr).map_err(|_| bad("请提供有效的论文 URL 或 arXiv ID"))?;
    let tmp = temporary(&app)?;
    for _ in 0..5 {
        let client = public_client(&url).await?;
        let response = client
            .get(url.clone())
            .send()
            .await
            .map_err(|_| err(502, "下载 PDF 失败"))?;
        if response.status().is_redirection() {
            let target = response
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| url.join(s).ok())
                .ok_or_else(|| bad("重定向无效"))?;
            url = target;
            continue;
        }
        if !response.status().is_success() {
            return Err(bad(format!("下载失败（{}）", response.status())));
        }
        let mut bytes = response.bytes_stream();
        let mut size = 0;
        let mut file = tokio::fs::File::from_std(tmp.reopen()?);
        while let Some(chunk) = bytes.next().await {
            let data = chunk.map_err(|_| bad("文件下载中断"))?;
            size += data.len() as u64;
            if size > LIMIT {
                return Err(err(413, "PDF 过大"));
            }
            file.write_all(&data).await?;
        }
        file.sync_all().await?;
        drop(file);
        let stem = FilePath::new(url.path())
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        return blocking(move || register(&app, tmp, v, source, stem)).await;
    }
    Err(bad("文件重定向次数过多"))
}
pub async fn public_client(url: &url::Url) -> Result<reqwest::Client> {
    let invalid = || bad("仅支持公开网络地址");
    let domain = url
        .domain()
        .filter(|d| d.contains('.'))
        .ok_or_else(invalid)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    let ips: Vec<_> = tokio::net::lookup_host((domain, url.port_or_known_default().unwrap()))
        .await
        .map_err(|_| invalid())?
        .collect();
    if ips.is_empty()
        || ips.iter().any(|addr| match addr.ip().to_canonical() {
            std::net::IpAddr::V4(ip) => {
                ip.is_private()
                    || ip.is_loopback()
                    || ip.is_link_local()
                    || ip.is_multicast()
                    || ip.octets()[0] == 0
                    || ip.octets()[0] >= 240
                    || (ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]))
            }
            std::net::IpAddr::V6(ip) => (ip.segments()[0] & 0xe000) != 0x2000,
        })
    {
        return Err(invalid());
    }
    reqwest::Client::builder()
        .no_proxy()
        .resolve_to_addrs(domain, &ips)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .connect_timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| invalid())
}
