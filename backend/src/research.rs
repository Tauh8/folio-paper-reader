//! Research tasks can only read the explicitly selected PDFs. The model never
//! supplies file paths, annotation coordinates or executable tool calls.
use super::*;
use rusqlite::{OptionalExtension, params};
use std::collections::HashSet;

fn meter(app: &Runtime) -> Result<rusqlite::Connection> {
    let c = workspace::db(app)?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS usage(id INTEGER PRIMARY KEY,day TEXT NOT NULL,model TEXT NOT NULL,input INTEGER NOT NULL,output INTEGER DEFAULT 0,estimated INTEGER DEFAULT 1,finished INTEGER DEFAULT 0);CREATE INDEX IF NOT EXISTS usage_day ON usage(day);")?;
    Ok(c)
}

fn policy(c: &rusqlite::Connection) -> Result<Value> {
    let data = c
        .query_row(
            "SELECT value FROM records WHERE name='ai.policy'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    serde_json::from_str(data.as_deref().unwrap_or("{}")).map_err(|_| bad("请重新设置 AI 使用权限"))
}
fn estimate(s: &str) -> usize {
    let (a, b) = s.chars().fold((0usize, 0usize), |(a, b), c| {
        if c.is_ascii() { (a + 1, b) } else { (a, b + 1) }
    });
    a.div_ceil(4) + b
}

pub async fn reserve(app: &App, model: &str, body: &Value) -> Result<i64> {
    let input = estimate(&body.to_string());
    let app = app.clone();
    let model = model.to_owned();
    blocking(move || {
        let mut c = meter(&app)?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let prefs = policy(&tx)?;
        if prefs["enabled"] == false {
            return Err(err(
                403,
                "AI 请求已暂停，可在研究工作台「用量与权限」中开启",
            ));
        }
        let cap = prefs["limit"].as_u64().unwrap_or(0);
        if cap > 0 {
            let used: u64 = tx.query_row(
                "SELECT COUNT(*) FROM usage WHERE day=date('now','localtime')",
                [],
                |r| r.get(0),
            )?;
            if used >= cap {
                return Err(err(429, "已达到今日 AI 调用上限，可在研究工作台调整"));
            }
        }
        tx.execute(
            "INSERT INTO usage(day,model,input) VALUES(date('now','localtime'),?,?)",
            params![model, input],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(id)
    })
    .await
}
pub async fn finish(app: &App, id: i64, observed: Option<(u64, u64)>, response: &str) {
    let app = app.clone();
    let output = estimate(response);
    let _ = blocking(move || {
        let c = meter(&app)?;
        if let Some((input, output)) = observed {
            c.execute(
                "UPDATE usage SET input=?,output=?,estimated=0,finished=1 WHERE id=?",
                params![input, output, id],
            )?;
        } else {
            c.execute(
                "UPDATE usage SET output=?,finished=1 WHERE id=?",
                params![output, id],
            )?;
        }
        Ok(())
    })
    .await;
}

pub async fn usage(State(app): State<App>) -> Result<Json<Value>> {
    blocking(move||{
        let c=meter(&app)?;
        let mut stmt=c.prepare("SELECT model,COUNT(*),sum(input),sum(output),sum(estimated),sum(finished) FROM usage WHERE day=date('now','localtime') GROUP BY model ORDER BY COUNT(*) DESC")?;
        let mut rows=stmt.query([])?;
        let mut list=vec![];
        while let Some(r)=rows.next()?{
            list.push(json!({"model":r.get::<_,String>(0)?,"calls":r.get::<_,u64>(1)?,"input":r.get::<_,u64>(2)?,"output":r.get::<_,u64>(3)?,"estimates":r.get::<_,u64>(4)?,"finished":r.get::<_,u64>(5)?}))
        }
        Ok(Json(json!({"models":list})))
    }).await
}
fn extracts(path: &FilePath, question: &str, cancel: &CancellationToken) -> Result<Vec<Value>> {
    let keywords = question
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.chars().count() > 2)
        .take(16)
        .map(str::to_lowercase)
        .collect::<Vec<_>>();
    let mut best = Vec::new();
    let (count, _, _) = pdf::inspect(path)?;
    // Include the end of long books without monopolising PDFium.
    let mut starts = (1..=count.min(96)).step_by(12).collect::<Vec<_>>();
    if count > 96 {
        starts.push((count.saturating_sub(11)).max(97));
    }
    for start in starts {
        if cancel.is_cancelled() {
            return Err(bad("任务已取消"));
        }
        let (_, pages) = pdf::text_batch(path, start)?;
        for (i, text) in pages.into_iter().enumerate() {
            let page = start + i as u32;
            if text.trim().is_empty() {
                continue;
            }
            let lower = text.to_lowercase();
            let mut strength = 0;
            let mut anchor = 0;
            for word in &keywords {
                if let Some(pos) = lower.find(word) {
                    if strength == 0 {
                        anchor = lower[..pos].chars().count().saturating_sub(240)
                    }
                    strength += lower.matches(word).take(5).count();
                }
            }
            if page == 1 {
                strength += 6
            }
            if lower.contains("conclusion")
                || lower.contains("discussion")
                || lower.contains("结论")
            {
                strength += 4
            }
            if lower.contains("experiment") || lower.contains("method") {
                strength += 2
            }
            let excerpt = text.chars().skip(anchor).take(1250).collect::<String>();
            best.push((strength, page, excerpt));
        }
        best.sort_by_key(|r| std::cmp::Reverse(r.0));
        best.truncate(4);
    }
    if best.is_empty() {
        return Err(bad("所选 PDF 没有可用的文字层，请先完成 OCR"));
    }
    Ok(best
        .into_iter()
        .map(|(_, page, text)| json!({"page":page,"text":text}))
        .collect())
}
async fn investigate(app: App, v: Value, cancel: CancellationToken) -> Result<Json<Value>> {
    if v["share"] != true {
        return Err(err(403, "需要明确授权发送所选文献片段"));
    }
    let p = model::Profile::current(&app)?;
    let question = string(&v, "question");
    let ids: Vec<String> =
        serde_json::from_value(v["ids"].clone()).map_err(|_| bad("文献选择无效"))?;
    if !(1..=6).contains(&ids.len())
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        || question.is_empty()
        || question.chars().count() > 1800
    {
        return Err(bad("请选择 1 到 6 篇不同的本地文献并填写问题"));
    }
    let mut docs = vec![];
    for (i, id) in ids.iter().enumerate() {
        let path = app.paper(id, true)?;
        let q = question.clone();
        let token = cancel.clone();
        let pages = blocking(move || extracts(&path, &q, &token)).await?;
        docs.push(json!({"doc":i+1,"pages":pages}));
    }
    let kind = if v["kind"] == "compare" {
        "逐篇对比核心观点、方法、实验结果、差异和局限。"
    } else {
        "综合各篇证据回答用户问题。"
    };
    let prompt = format!(
        r#"你是 Folio 联合研究助手。{kind} 按照输入中从 1 开始的 doc 序号称呼文献。请用中文，分清事实和推论，缺失证据要说明。只能基于提供的片段。输出 {{"answer":"综合分析，引用用 [1] 这样的文献编号","evidence":[{{"doc":1,"page":1,"quote":"连续逐字原文","point":"此条证据支持的观点"}}]}}。每篇至少一条证据，quote 必须来自对应页，选 15 到 220 字，不翻译，不加省略号。"#
    );
    let reply = model::structured(
        &app,
        &p,
        &prompt,
        &json!({"question":question,"documents":docs}),
    )
    .await?;
    let answer = string(&reply, "answer");
    if answer.is_empty() {
        return Err(err(502, "模型没有返回可用的研究结果"));
    }
    let evidence = reply["evidence"].as_array().cloned().unwrap_or_default();
    blocking(move||{
        let mut verified=vec![];
        for e in evidence.iter().take(24){
            let Some(doc)=e["doc"].as_u64().and_then(|x|x.checked_sub(1)).map(|x|x as usize).filter(|n|*n<ids.len())else{continue};
            let Some(page)=e["page"].as_u64().and_then(|n|u32::try_from(n).ok())else{continue};
            let quote=string(e,"quote");
            if !(8..=600).contains(&quote.chars().count())||!docs[doc]["pages"].as_array().unwrap().iter().any(|r|r["page"]==page&&pdf::fold(&string(r,"text")).contains(&pdf::fold(&quote))){continue}
            let id=&ids[doc];
            if let Ok(rects)=pdf::locate(&app.paper(id,true)?,page,&quote){
                verified.push(json!({"id":id,"page":page,"rects":rects,"quote":quote,"point":clip(&string(e,"point"),600)}));
            }
        }
        Ok(Json(json!({"model":p.model,"answer":clip(&answer,30000),"unverified":evidence.len()-verified.len(),"evidence":verified})))
    }).await
}
pub async fn run(State(app): State<App>, Json(v): Json<Value>) -> Result<Json<Value>> {
    let id = Uuid::parse_str(&string(&v, "job")).map_err(|_| bad("无效的任务编号"))?;
    let cancel = CancellationToken::new();
    {
        let mut jobs = app.jobs.lock().unwrap();
        if jobs.len() >= 2 || jobs.contains_key(&id) {
            return Err(err(429, "已有任务在执行，请稍后再试"));
        }
        jobs.insert(id, cancel.clone());
    }
    struct Guard(App, Uuid, CancellationToken);
    impl Drop for Guard {
        fn drop(&mut self) {
            self.2.cancel();
            self.0.jobs.lock().unwrap().remove(&self.1);
        }
    }
    let _guard = Guard(app.clone(), id, cancel.clone());
    tokio::select! {
        _=cancel.cancelled()=>Err(err(409,"任务已取消")),
        result=investigate(app,v,cancel.clone())=>result
    }
}
