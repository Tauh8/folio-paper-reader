//! Disposable local text index. PDF files and user records remain authoritative.
//! Commit a single batch at a time so reader operations can use PDFium between batches.
use super::*;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashSet;

fn index(app: &Runtime) -> Result<Connection> {
    let path = app.state.join("search.sqlite3");
    if path.is_symlink() {
        return Err(missing());
    }
    let c = Connection::open(path)?;
    c.busy_timeout(Duration::from_secs(10))?;
    c.execute_batch("PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS indexed(id TEXT PRIMARY KEY, stamp TEXT, total INTEGER, done INTEGER);
      CREATE TABLE IF NOT EXISTS pages(id TEXT,page INTEGER,body TEXT,PRIMARY KEY(id,page));
      CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(text, tokenize='trigram', detail=none);")?;
    Ok(c)
}
fn stamp(path: &FilePath) -> Result<String> {
    Ok(format!(
        "{}-{}",
        library::version(path)?,
        path.metadata()?.len()
    ))
}
fn batch(app: &Runtime, db: &mut Connection, id: &str) -> Result<Value> {
    let path = app.paper(id, true)?;
    let version = stamp(&path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let status = tx
        .query_row(
            "SELECT done,total FROM indexed WHERE id=? AND stamp=?",
            params![id, &version],
            |r| Ok((r.get::<_, u32>(0)?, r.get::<_, u32>(1)?)),
        )
        .optional()?;
    if let Some((done, total)) = status
        && done >= total
    {
        return Ok(json!({"done":true,"total":total}));
    }
    if status.is_none() {
        tx.execute(
            "DELETE FROM terms WHERE rowid IN (SELECT rowid FROM pages WHERE id=?)",
            [id],
        )?;
        tx.execute("DELETE FROM pages WHERE id=?", [id])?;
    }
    let mut n = status.map_or(0, |s| s.0);
    let (total, texts) = pdf::text_batch(&path, n + 1)?;
    if version != stamp(&path)? {
        return Err(err(409, "文献刚刚更新，请重试"));
    }
    for text in texts {
        n += 1;
        tx.execute("INSERT INTO pages VALUES(?,?,?)", params![id, n, text])?;
        tx.execute(
            "INSERT INTO terms(rowid,text) VALUES(?,?)",
            params![tx.last_insert_rowid(), pdf::fold(&text)],
        )?;
    }
    tx.execute(
        "INSERT OR REPLACE INTO indexed VALUES(?,?,?,?)",
        params![id, version, total, n],
    )?;
    tx.commit()?;
    Ok(json!({"done":n==total,"page":n,"total":total}))
}
fn excerpt(body: &str, query: &str) -> String {
    let body = body.replace(['\x02', '\u{ad}'], "");
    let norm = pdf::fold(&body);
    let position = norm
        .find(query)
        .map_or(0, |pos| norm[..pos].chars().count());
    let mut offset = 0;
    let mut start = 0;
    for (i, ch) in body.chars().enumerate() {
        if offset >= position {
            start = i.saturating_sub(68);
            break;
        }
        if !ch.is_whitespace() && ch != '-' {
            offset += 1
        }
    }
    format!(
        "{}{}",
        if start > 0 { "…" } else { "" },
        body.chars().skip(start).take(195).collect::<String>()
    )
}
fn find(app: &Runtime, c: &Connection, v: &Value) -> Result<Value> {
    let scope = v["ids"].as_array().ok_or_else(missing)?;
    let mut indexed = HashMap::<String, String>::new();
    let mut q = c.prepare("SELECT id,stamp FROM indexed WHERE done=total")?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        indexed.insert(row.get(0)?, row.get(1)?);
    }
    let mut valid = HashSet::new();
    let mut todo = vec![];
    let mut missing_files = 0;
    for id in scope.iter().filter_map(Value::as_str) {
        let Ok(path) = app.paper(id, true) else {
            missing_files += 1;
            continue;
        };
        if indexed
            .get(id)
            .is_some_and(|v| stamp(&path).as_ref().ok() == Some(v))
        {
            valid.insert(id);
        } else {
            todo.push(id)
        }
    }
    let query = pdf::fold(&string(v, "query"));
    if query.len() > 1024 {
        return Err(bad("检索词过长"));
    }
    let mut hits = vec![];
    let mut count = 0;
    let offset = v["offset"].as_u64().unwrap_or_default() as usize;
    if !query.is_empty() && !valid.is_empty() {
        let single = scope.len() == 1;
        let mut q=c.prepare(if single{
            "SELECT p.id,p.page,p.body FROM pages p JOIN terms t ON p.rowid=t.rowid WHERE p.id=?2 AND instr(t.text,?1)>0 ORDER BY p.page"
        }else{
            "SELECT p.id,p.page,p.body FROM terms t JOIN pages p ON t.rowid=p.rowid WHERE t.text LIKE ?1 AND instr(t.text,?2)>0 ORDER BY t.rowid"
        })?;
        let mut rows = if single {
            q.query(params![query, scope[0].as_str()])?
        } else {
            q.query(params![format!("%{query}%"), query])?
        };
        while let Some(row) = rows.next()? {
            let id = row.get::<_, String>(0)?;
            if !valid.contains(id.as_str()) {
                continue;
            }
            count += 1;
            if count <= offset || hits.len() >= 80 {
                continue;
            }
            let body = row.get::<_, String>(2)?;
            hits.push(json!({"id":id,"page":row.get::<_,u32>(1)?,"excerpt":excerpt(&body,&query),"matches":pdf::fold(&body).matches(&query).count()}));
        }
    }
    Ok(json!({"hits":hits,"total":count,"indexed":valid.len(),"todo":todo,"missing":missing_files}))
}
pub async fn run(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    blocking(move || {
        let id = string(&v, "id");
        match v["op"].as_str() {
            Some("locate") => {
                let page = v["page"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .ok_or_else(missing)?;
                let rects = pdf::matched(
                    &app.paper(&id, true)?,
                    page,
                    &string(&v, "query"),
                    v["unique"] == true,
                )?;
                Ok(Json(json!({"id":id,"page":page,"rects":rects})))
            }
            Some("index") => batch(&app, &mut index(&app)?, &id).map(Json),
            Some("find") => find(&app, &index(&app)?, &v).map(Json),
            _ => Err(bad("未知的检索操作")),
        }
    })
    .await
}

// The same page cache serves the search panel and scoped conversations.
// Never read rows for other papers, including stale copies of a replaced PDF.
pub struct Pages(Connection);
impl Pages {
    pub fn open(app: &Runtime) -> Result<Self> {
        Ok(Self(index(app)?))
    }
    pub fn visit(
        &mut self,
        app: &Runtime,
        id: &str,
        cancel: &CancellationToken,
        mut accept: impl FnMut(u32, String),
    ) -> Result<()> {
        let path = app.paper(id, true)?;
        let original = stamp(&path)?;
        loop {
            if cancel.is_cancelled() {
                return Err(err(409, "已停止检索"));
            }
            if batch(app, &mut self.0, id)?["done"] == true {
                break;
            }
            std::thread::yield_now();
        }
        let mut q=self.0.prepare_cached("SELECT page, body FROM pages JOIN indexed USING(id) WHERE id=? AND stamp=? AND done=total ORDER BY page")?;
        let mut rows = q.query(params![id, original])?;
        while let Some(row) = rows.next()? {
            if cancel.is_cancelled() {
                return Err(err(409, "已停止检索"));
            }
            accept(row.get(0)?, row.get(1)?);
        }
        if stamp(&path)? != original {
            return Err(err(409, "PDF 在检索时已更改"));
        }
        Ok(())
    }
}
