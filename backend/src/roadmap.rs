//! Bounded map / plan / assign pipeline. Only successful reading cards are cached.
use super::*;
use futures_util::{FutureExt, StreamExt, stream};
use sha2::{Digest, Sha256};
use tokio::sync::mpsc;
const PARALLEL: usize = 6;
const BATCH: usize = 25;
const CARD: &str = "阅读这篇论文的元数据和节选，生成简洁中文阅读卡片。返回 {headline,methodFamily,takeaway,keyConcepts:[术语],role,priority}。不要补造未出现的结论。";
const PLAN: &str = "根据阅读卡片和用户的学习目标，构建两级学术阅读路线。生成中文 JSON {title,overview,readingAdvice,stages:[{id,title,folderName,summary,order}],clusters:[{id,stageId,title,folderName,summary,order}],stageEdges:[{from,to,relation,label}],clusterEdges:[]}。阶段按先修关系排序，各级 id 唯一，目录名简短，不包含斜杠。";
const ASSIGN: &str = "只使用给定蓝图的 stageId 与 clusterId，为本批每篇论文归类并提炼关联。返回 {nodes:[{paperId,stageId,clusterId,order,role,priority,headline,takeaway,keyConcepts}],edges:[{from,to,relation,label}]}。role 取 foundation/core/method/system/benchmark/survey/application，priority 取 must/recommended/optional。from 和 to 是论文 ID，relation 取 prerequisite/extends/compares/applies。";
fn validate(v: &Value) -> Result<()> {
    let papers = v["papers"].as_array().ok_or_else(|| bad("需要论文列表"))?;
    let mut ids = std::collections::HashSet::new();
    if !(1..=2000).contains(&papers.len())
        || string(v, "folder").is_empty()
        || string(v, "folder").chars().count() > 240
        || string(v, "instruction").chars().count() > 1000
        || papers.iter().any(|p| {
            let id = string(p, "id");
            id.is_empty() || id.len() > 160 || !ids.insert(id)
        })
    {
        return Err(bad("请检查文件夹、论文数量和重复标识"));
    }
    Ok(())
}
async fn card(app: &App, p: &model::Profile, paper: &Value) -> Result<(Value, bool)> {
    let pid = string(paper, "id");
    let path = app.paper(&pid, true).ok();
    let version = path.as_deref().and_then(|path| library::version(path).ok());
    let key = format!(
        "{:x}",
        Sha256::digest(json!([CARD, p.identity(), version, paper]).to_string())
    );
    let cache = app.state.join("cards").join(key);
    if let Ok(raw) = tokio::fs::read(&cache).await
        && let Ok(v) = serde_json::from_slice::<Value>(&raw)
        && v["paperId"] == pid
    {
        return Ok((v, true));
    }
    let excerpt = blocking(move || {
        Ok(path
            .as_deref()
            .and_then(|path| pdf::sample(path).ok())
            .unwrap_or_default())
    })
    .await?;
    let mut data =
        model::structured(app, p, CARD, &json!({"paper":paper,"excerpt":excerpt})).await?;
    if !data.is_object() || string(&data, "headline").is_empty() {
        return Err(err(502, "阅读卡片缺少标题，请重试"));
    }
    data["paperId"] = json!(pid);
    data["title"] = paper["title"].clone();
    data["year"] = paper["year"].clone();
    data["readPdf"] = json!(!excerpt.trim().is_empty());
    if let Some(ver) = version {
        data["pdfVersion"] = json!(ver);
    }
    let _ = atomic(&cache, data.to_string().as_bytes());
    Ok((data, false))
}

/// Load cached Roadmap reading cards for the requested paper IDs from both
/// `state/cards/*` and saved `roadmaps` records in `workspace.sqlite3`.
/// Never fails if caches are missing or partially corrupted.
pub fn cached_cards(app: &Runtime, ids: &[String]) -> HashMap<String, Value> {
    let wanted: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
    if wanted.is_empty() {
        return HashMap::new();
    }
    let versions: HashMap<&str, String> = ids
        .iter()
        .filter_map(|id| {
            let path = app.paper(id, true).ok()?;
            let ver = library::version(&path).ok()?;
            Some((id.as_str(), ver))
        })
        .collect();
    // (exact_version_match, mtime_nanos, card_json)
    let mut best: HashMap<String, (bool, u128, Value)> = HashMap::new();

    if let Ok(entries) = fs::read_dir(app.state.join("cards")) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_symlink() || !path.is_file() {
                continue;
            }
            let Ok(raw) = fs::read(&path) else {
                continue;
            };
            let Ok(v) = serde_json::from_slice::<Value>(&raw) else {
                continue;
            };
            let pid = string(&v, "paperId");
            if pid.is_empty() || !wanted.contains(pid.as_str()) {
                continue;
            }
            let headline = string(&v, "headline");
            let takeaway = string(&v, "takeaway");
            if headline.is_empty() && takeaway.is_empty() {
                continue;
            }
            let exact = v["pdfVersion"]
                .as_str()
                .is_some_and(|cv| versions.get(pid.as_str()).is_some_and(|cur| cur == cv));
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            let card = json!({
                "headline": clip(&headline, 160),
                "methodFamily": clip(&string(&v, "methodFamily"), 80),
                "takeaway": clip(&takeaway, 420),
                "keyConcepts": v["keyConcepts"].as_array().map(|a| {
                    a.iter().filter_map(Value::as_str).take(8).map(|s| clip(s, 48)).collect::<Vec<_>>()
                }).unwrap_or_default(),
                "role": clip(&string(&v, "role"), 32),
                "priority": clip(&string(&v, "priority"), 32),
                "readPdf": v["readPdf"] == true,
                "source": "roadmap_card_cache"
            });
            let replace = match best.get(&pid) {
                None => true,
                Some((prev_exact, prev_mtime, _)) => {
                    (exact && !*prev_exact) || (exact == *prev_exact && mtime >= *prev_mtime)
                }
            };
            if replace {
                best.insert(pid, (exact, mtime, card));
            }
        }
    }

    // Supplement any remaining papers from saved Roadmap nodes in workspace.sqlite3.
    if best.len() < wanted.len()
        && let Ok(conn) = workspace::db(app)
        && let Ok(raw) =
            conn.query_row("SELECT value FROM records WHERE name='roadmaps'", [], |r| {
                r.get::<_, String>(0)
            })
        && let Ok(Value::Object(maps)) = serde_json::from_str::<Value>(&raw)
    {
        for roadmap in maps.values() {
            let Some(nodes) = roadmap["nodes"].as_array() else {
                continue;
            };
            for node in nodes {
                let pid = string(node, "paperId");
                if pid.is_empty() || !wanted.contains(pid.as_str()) || best.contains_key(&pid) {
                    continue;
                }
                let headline = string(node, "headline");
                let takeaway = string(node, "takeaway");
                if headline.is_empty() && takeaway.is_empty() {
                    continue;
                }
                best.insert(
                    pid,
                    (
                        false,
                        0,
                        json!({
                            "headline": clip(&headline, 160),
                            "methodFamily": clip(&string(node, "methodFamily"), 80),
                            "takeaway": clip(&takeaway, 420),
                            "keyConcepts": node["keyConcepts"].as_array().map(|a| {
                                a.iter().filter_map(Value::as_str).take(8).map(|s| clip(s, 48)).collect::<Vec<_>>()
                            }).unwrap_or_default(),
                            "role": clip(&string(node, "role"), 32),
                            "priority": clip(&string(node, "priority"), 32),
                            "readPdf": node["readPdf"] == true,
                            "source": "roadmap_node"
                        }),
                    ),
                );
            }
        }
    }

    best.into_iter().map(|(k, (_, _, v))| (k, v)).collect()
}
type Feed = mpsc::UnboundedSender<Value>;
async fn pipeline(app: &App, p: &model::Profile, v: &Value, job: Uuid, tx: &Feed) -> Result<Value> {
    let input = v["papers"].as_array().unwrap();
    let total = input.len();
    let event = |e| {
        let _ = tx.send(e);
    };
    event(
        json!({"type":"stage","phase":"reading","jobId":job,"total":total,"concurrency":PARALLEL,"message":"正在阅读论文并整理证据…"}),
    );
    let mut queue = stream::iter(input.iter().cloned().enumerate())
        .map(|(i, item)| async move { card(app, p, &item).await.map(|c| (i, c)) })
        .buffer_unordered(PARALLEL);
    let mut cards = vec![Value::Null; total];
    let (mut done, mut cached, mut read) = (0, 0, 0);
    while let Some(next) = queue.next().await {
        let (index, (data, hit)) = next?;
        done += 1;
        cached += usize::from(hit);
        read += usize::from(data["readPdf"] == true);
        event(
            json!({"type":"paper_done","done":done,"total":total,"cached":cached,"readPdfCount":read,"readPdf":data["readPdf"],"fromCache":hit,"headline":data["headline"],"methodFamily":data["methodFamily"],"paperId":data["paperId"]}),
        );
        cards[index] = data;
    }
    event(json!({"type":"stage","phase":"architect","message":"正在规划主题和先修关系…"}));
    let mut outline: Vec<Value> = cards
        .iter()
        .map(|c| {
            json!([
                clip(&string(c, "headline"), 50),
                clip(&string(c, "methodFamily"), 30),
                c["year"]
            ])
        })
        .collect();
    if total > 250 {
        let mut groups = vec![];
        for chunk in outline.chunks(100) {
            let data=model::structured(app,p,"概括本组论文中的主要研究方向、学习顺序和关联，输出 {topics:[简短字符串]}，最多十项。",&json!(chunk)).await?;
            groups.push(data["topics"].clone())
        }
        outline = groups;
    }
    let mut roadmap = model::structured(
        app,
        p,
        PLAN,
        &json!({"folder":v["folder"],"instruction":v["instruction"],"cards":outline}),
    )
    .await?;
    let stages = roadmap["stages"]
        .as_array()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| err(502, "模型未返回有效的阅读阶段"))?;
    let first = string(&stages[0], "id");
    event(json!({"type":"blueprint","stages":stages}));
    let batches = total.div_ceil(BATCH);
    event(
        json!({"type":"stage","phase":"assigning","batchTotal":batches,"message":"正在分配论文和关联…"}),
    );
    let mut nodes = vec![];
    let mut edges = vec![];
    for (i, chunk) in cards.chunks(BATCH).enumerate() {
        let result=model::structured(app,p,ASSIGN,&json!({"stages":stages,"clusters":roadmap["clusters"],"cards":chunk,"instruction":v["instruction"]})).await?;
        let assigned = result["nodes"]
            .as_array()
            .ok_or_else(|| err(502, "未收到论文归类结果"))?;
        for item in chunk {
            let mut node = assigned
                .iter()
                .find(|v| v["paperId"] == item["paperId"])
                .cloned()
                .unwrap_or_else(|| item.clone());
            if !stages.iter().any(|s| s["id"] == node["stageId"]) {
                node["stageId"] = json!(first)
            }
            nodes.push(node)
        }
        if let Some(items) = result["edges"].as_array() {
            edges.extend(items.iter().cloned())
        }
        event(json!({"type":"batch_done","batchDone":i+1,"batchTotal":batches}));
    }
    roadmap["nodes"] = json!(nodes);
    roadmap["edges"] = json!(edges);
    Ok(roadmap)
}
pub async fn fallback(app: &App, p: &model::Profile, v: Value) -> Result<Response> {
    validate(&v)?;
    let (tx, _) = mpsc::unbounded_channel();
    Ok(Json(json!({"roadmap":pipeline(app,p,&v,Uuid::new_v4(),&tx).await?})).into_response())
}
pub async fn run(State(app): State<App>, Json(v): Json<Value>) -> Result<Response> {
    validate(&v)?;
    let p = model::Profile::current(&app)?;
    let id = Uuid::new_v4();
    let token = CancellationToken::new();
    {
        let mut jobs = app.jobs.lock().unwrap();
        if jobs.len() >= 2 {
            return Err(err(429, "已有路线图在生成，请稍后重试"));
        }
        jobs.insert(id, token.clone());
    }
    let (tx, mut rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let work = std::panic::AssertUnwindSafe(pipeline(&app, &p, &v, id, &tx)).catch_unwind();
        let last = tokio::select! {
            _=token.cancelled()=>json!({"type":"stopped"}),
            _=tx.closed()=>json!({"type":"stopped"}),
            result=work=>match result{
                Ok(Ok(data))=>json!({"type":"done","roadmap":data}),
                Ok(Err(e))=>json!({"type":"error","error":e.1}),
                Err(_)=>json!({"type":"error","error":"路线图任务异常结束"})
            }
        };
        app.jobs.lock().unwrap().remove(&id);
        let _ = tx.send(last);
    });
    let stream = async_stream::stream! {
        while let Some(event)=rx.recv().await{yield Ok::<_,std::convert::Infallible>(format!("{event}\n"))}
    };
    Ok((
        [(header::CONTENT_TYPE, "application/x-ndjson")],
        Body::from_stream(stream),
    )
        .into_response())
}
pub async fn stop(State(app): State<App>, Path(id): Path<Uuid>) -> Json<Value> {
    if let Some(job) = app.jobs.lock().unwrap().get(&id) {
        job.cancel()
    }
    Json(json!({"ok":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_ids_cannot_silently_drop_a_paper() {
        assert!(validate(&json!({"folder":"papers","papers":[{"id":"p1"},{"id":"p1"}]})).is_err());
        assert!(validate(&json!({"folder":"papers","papers":[{"id":"p1"},{"id":"p2"}]})).is_ok());
    }
}
