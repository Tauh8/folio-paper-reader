//! Desktop state. Keep catalog.json interoperable with the import tools and
//! keep the original WebKit keys readable by older versions of Folio.
use super::*;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("workspace: {e}");
        err(500, "本地数据库不可用，请检查磁盘空间和备份")
    }
}

pub fn db(app: &Runtime) -> Result<Connection> {
    let path = app.state.join("workspace.sqlite3");
    if path.is_symlink() {
        return Err(missing());
    }
    let mut c = Connection::open(path)?;
    c.busy_timeout(Duration::from_secs(8))?;
    let version: i32 = c.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version > 1 {
        return Err(err(409, "需要更新版本的 Folio 才能读取此文献库"));
    }
    if version == 0 {
        c.pragma_update(None, "journal_mode", "WAL")?;
        let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS records(name TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value)), rev INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, paper TEXT NOT NULL);
        PRAGMA user_version=1;")?;
        tx.commit()?;
    }
    Ok(c)
}

fn check_name(key: &str) -> Result<()> {
    if key.is_empty()
        || key.len() > 250
        || key.starts_with('_')
        || key.contains('/')
        || key.chars().any(char::is_control)
    {
        return Err(bad("无效的工作区记录"));
    }
    Ok(())
}

fn read(c: &Connection) -> Result<Value> {
    let mut q = c.prepare("SELECT name,value,rev FROM records")?;
    let mut rows = q.query([])?;
    let mut values = json!({});
    let mut revisions = json!({});
    while let Some(r) = rows.next()? {
        let key = r.get::<_, String>(0)?;
        values[&key] =
            serde_json::from_str(&r.get::<_, String>(1)?).map_err(|_| bad("工作区记录损坏"))?;
        revisions[&key] = json!(r.get::<_, i64>(2)?);
    }
    let epoch: String = c.query_row("SELECT value FROM meta WHERE name='epoch'", [], |r| {
        r.get(0)
    })?;
    Ok(json!({"values":values,"revisions":revisions,"epoch":epoch}))
}

fn migrate(c: &Connection, seed: &Value) -> Result<()> {
    let epoch = Uuid::new_v4().to_string();
    c.execute("INSERT INTO meta VALUES('epoch',?)", [epoch])?;
    for (name, value) in seed.as_object().ok_or_else(|| bad("无效的迁移数据"))? {
        check_name(name)?;
        c.execute(
            "INSERT INTO records VALUES(?,?,1)",
            params![name, value.to_string()],
        )?;
    }
    Ok(())
}

// The catalogue is also written by offline importers. Refresh its SQL
// projection on change, without rewriting or reordering the source file.
pub fn project(app: &Runtime, c: &mut Connection) -> Result<()> {
    let file = app.lib.join("catalog.json");
    let stamp = if file.exists() {
        library::version(&file)?
    } else {
        "empty".into()
    };
    if c.query_row("SELECT value FROM meta WHERE name='catalog'", [], |r| {
        r.get::<_, String>(0)
    })
    .optional()?
    .as_ref()
        == Some(&stamp)
    {
        return Ok(());
    }
    let catalog = app.catalog()?;
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute("DELETE FROM documents", [])?;
    {
        let mut q = tx.prepare("INSERT OR REPLACE INTO documents VALUES(?,?)")?;
        for p in catalog["papers"].as_array().unwrap() {
            q.execute([string(p, "id"), p.to_string()])?;
        }
    }
    tx.execute("INSERT OR REPLACE INTO meta VALUES('catalog',?)", [stamp])?;
    tx.commit()?;
    Ok(())
}

fn update(app: &Runtime, v: Value) -> Result<Json<Value>> {
    let _gate = app.storage.read().unwrap();
    let mut c = db(app)?;
    if v["op"] == "open" {
        project(app, &mut c)?
    }
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let epoch = tx
        .query_row("SELECT value FROM meta WHERE name='epoch'", [], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    let result = if v["op"] == "open" {
        if epoch.is_none() {
            migrate(&tx, &v["seed"])?
        }
        read(&tx)?
    } else {
        let conflict = || err(409, "其他窗口已更新此记录，请重新载入后再编辑");
        if epoch.is_none() || epoch.as_deref() != v["epoch"].as_str() {
            return Err(conflict());
        }
        let name = string(&v, "key");
        check_name(&name)?;
        let old = tx
            .query_row(
                "SELECT rev,value FROM records WHERE name=?",
                [&name],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        let rev = old.as_ref().map_or(0, |r| r.0);
        if v["op"] == "read" {
            // A window may have been suspended while another committed this key.
            // Only send the potentially large value if the cached revision is stale.
            let mut snapshot = json!({"rev":rev});
            if Some(rev) != v["rev"].as_i64()
                && let Some((_, raw)) = old
            {
                snapshot["value"] =
                    serde_json::from_str(&raw).map_err(|_| bad("工作区记录损坏"))?;
            }
            return Ok(Json(snapshot));
        }
        let value = v
            .get("value")
            .ok_or_else(|| bad("缺少保存内容"))?
            .to_string();
        if old.is_none_or(|r| r.1 != value) {
            if Some(rev) != v["rev"].as_i64() {
                return Err(conflict());
            }
            tx.execute(
                "INSERT OR REPLACE INTO records VALUES(?,?,?)",
                params![name, value, rev + 1],
            )?;
            json!({"rev":rev+1})
        } else {
            json!({"rev":rev})
        }
    };
    tx.commit()?;
    Ok(Json(result))
}

pub async fn workspace(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let boot = v["op"] == "open";
    let other = app.clone();
    let result = blocking(move || update(&other, v)).await?;
    if boot && app.desktop && !app.backing.swap(true, std::sync::atomic::Ordering::SeqCst) {
        tokio::task::spawn_blocking(move || {
            if let Err(e) = automatic(&app) {
                eprintln!("备份未完成 {}", e.1);
                *app.backup_error.lock().unwrap() = Some(e.1);
            } else {
                *app.backup_error.lock().unwrap() = None;
            }
            app.backing
                .store(false, std::sync::atomic::Ordering::SeqCst);
        });
    }
    Ok(result)
}

fn root(app: &Runtime) -> Result<PathBuf> {
    let path = app.state.join("snapshots");
    if path.is_symlink() {
        return Err(missing());
    }
    fs::create_dir_all(&path)?;
    Ok(path)
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn history(app: &Runtime) -> Result<Vec<Value>> {
    let mut items = vec![];
    for entry in fs::read_dir(root(app)?)? {
        let entry = entry?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if Uuid::parse_str(&id).is_err() || !entry.file_type()?.is_dir() {
            continue;
        }
        let file = entry.path().join("info.json");
        if let Ok(data) = fs::read(file)
            && let Ok(mut item) = serde_json::from_slice::<Value>(&data)
        {
            item["id"] = json!(id);
            items.push(item);
        }
    }
    items.sort_by_key(|i| std::cmp::Reverse(i["time"].as_u64()));
    Ok(items)
}
const DIRS: [&str; 5] = ["papers", "uploads", "originals", "cards", "roadmap_cards"];
fn resolve(app: &Runtime, relative: &str) -> Result<PathBuf> {
    if relative == "catalog.json" {
        return Ok(app.lib.join(relative));
    }
    let (dir, name) = relative.split_once('/').ok_or_else(missing)?;
    if !DIRS.contains(&dir)
        || name.starts_with('.')
        || name.contains(['/', '\\', ':'])
        || name.is_empty()
    {
        return Err(missing());
    }
    let target = if matches!(dir, "papers" | "uploads") {
        &app.lib
    } else {
        &app.state
    };
    if target.join(dir).is_symlink() {
        return Err(missing());
    }
    Ok(target.join(relative))
}
fn snapshot(app: &Runtime, kind: &str) -> Result<Value> {
    let dir = root(app)?;
    let tmp = tempfile::tempdir_in(&dir)?;
    let mut files = Vec::new();
    let records;
    {
        // Copy while writers are paused. macOS uses copy-on-write on APFS.
        // No hard links to live PDFs. Hashing happens after releasing writers.
        let _gate = (kind != "before").then(|| app.storage.write().unwrap());
        records = read(&db(app)?)?["values"].take();
        if app.lib.join("catalog.json").is_file() {
            files.push("catalog.json".into())
        }
        for sub in DIRS {
            let folder = resolve(app, &format!("{sub}/file"))?
                .parent()
                .unwrap()
                .to_path_buf();
            if !folder.exists() {
                continue;
            }
            fs::create_dir(tmp.path().join(sub))?;
            for entry in fs::read_dir(folder)? {
                let e = entry?;
                let name = e.file_name().to_string_lossy().into_owned();
                if !name.starts_with('.') && e.file_type()?.is_file() {
                    files.push(format!("{sub}/{name}"))
                }
            }
        }
        for name in &files {
            let src = resolve(app, name)?;
            if src.is_symlink() {
                return Err(missing());
            }
            fs::copy(src, tmp.path().join(name))?;
        }
    }
    atomic(
        &tmp.path().join("records.json"),
        &serde_json::to_vec(&records).unwrap(),
    )?;
    let mut hashes = json!({});
    for name in files.iter().map(String::as_str).chain(["records.json"]) {
        hashes[name] = json!(library::digest(&tmp.path().join(name))?);
    }
    let id = Uuid::new_v4().to_string();
    let manifest = tmp.path().join("manifest.json");
    atomic(&manifest, &serde_json::to_vec(&hashes).unwrap())?;
    let info = json!({"id":id,"time":now(),"kind":kind,"count":files.len(),"sha":library::digest(&manifest)?});
    atomic(
        &tmp.path().join("info.json"),
        &serde_json::to_vec(&info).unwrap(),
    )?;
    let staged = tmp.keep();
    fs::rename(staged, dir.join(id))?;
    Ok(info)
}
fn automatic(app: &Runtime) -> Result<()> {
    let _lock = app.lock("snapshots")?;
    let list = history(app)?;
    let mut auto = list.iter().filter(|i| i["kind"] == "auto");
    if auto
        .next()
        .is_some_and(|i| now().saturating_sub(i["time"].as_u64().unwrap_or_default()) < 86400)
    {
        return Ok(());
    }
    snapshot(app, "auto")?;
    for item in auto.skip(1) {
        fs::remove_dir_all(root(app)?.join(string(item, "id")))?;
    }
    Ok(())
}

fn verified(app: &Runtime, id: Uuid) -> Result<(Value, Vec<String>)> {
    let item = history(app)?
        .into_iter()
        .find(|i| i["id"] == id.to_string())
        .ok_or_else(missing)?;
    let dir = root(app)?.join(id.to_string());
    let invalid = || bad("备份校验失败，未恢复此备份");
    let manifest = dir.join("manifest.json");
    if library::digest(&manifest)? != item["sha"] {
        return Err(invalid());
    }
    let hashes: HashMap<String, String> =
        serde_json::from_slice(&fs::read(manifest)?).map_err(|_| invalid())?;
    if !hashes.contains_key("records.json") {
        return Err(invalid());
    }
    let mut files = Vec::new();
    for (name, sha) in hashes {
        if name != "records.json" {
            resolve(app, &name)?;
            files.push(name.clone());
        }
        let src = dir.join(name);
        if src.is_symlink() || src.parent().unwrap().is_symlink() || library::digest(&src)? != sha {
            return Err(invalid());
        }
    }
    let records: Value =
        serde_json::from_slice(&fs::read(dir.join("records.json"))?).map_err(|_| invalid())?;
    if !records.is_object() {
        return Err(invalid());
    }
    Ok((records, files))
}
fn restore(app: &Runtime, id: Uuid) -> Result<()> {
    let (records, files) = verified(app, id)?;
    // A new recovery point must succeed before touching any originals.
    let _gate = app.storage.write().unwrap();
    let guard = snapshot(app, "before")?;
    let src = root(app)?.join(id.to_string());
    let safety = root(app)?.join(string(&guard, "id"));
    let mut c = db(app)?;
    let mut written = Vec::<String>::new();
    let result = (|| -> Result<()> {
        let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch("DELETE FROM records; DELETE FROM meta; DELETE FROM documents;")?;
        migrate(&tx, &records)?;
        for name in &files {
            let dest = resolve(app, name)?;
            fs::create_dir_all(dest.parent().unwrap())?;
            atomic(&dest, &fs::read(src.join(name))?)?;
            written.push(name.clone());
        }
        if !src.join("catalog.json").exists() {
            atomic(
                &app.lib.join("catalog.json"),
                br#"{"papers":[],"folders":[]}"#,
            )?;
            written.push("catalog.json".into());
        }
        tx.commit()?;
        Ok(())
    })();
    if let Err(error) = result {
        for name in written {
            let file = safety.join(&name);
            if file.is_file() {
                atomic(&resolve(app, &name)?, &fs::read(file)?)?
            }
        }
        return Err(error);
    }
    Ok(())
}
pub async fn backups(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    blocking(move || {
        if v["op"] != "list" {
            let _lock = app.lock("snapshots")?;
            match v["op"].as_str() {
                Some("create") => {
                    snapshot(&app, "manual")?;
                }
                Some("restore") if v["confirm"] == true => restore(
                    &app,
                    Uuid::parse_str(&string(&v, "id")).map_err(|_| missing())?,
                )?,
                _ => return Err(bad("请确认备份操作")),
            }
        }
        Ok(Json(
            json!({"items":history(&app)?,"error":app.backup_error.lock().unwrap().clone()}),
        ))
    })
    .await
}
