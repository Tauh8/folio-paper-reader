//! Local, model-budget-aware multi-document retrieval and scoped paper readers.
//! Document numbers are fixed by the user's selection; neither search terms
//! nor model responses can add papers outside the selected scope.
use super::*;
use regex::Regex;
use rusqlite::OptionalExtension;
use std::collections::{BTreeMap, BTreeSet};

const CHUNK: usize = 1500;

#[derive(Clone, Copy, Debug)]
pub struct Budget {
    pub max_passages: usize,
    pub max_chars: usize,
}

impl Budget {
    pub fn from_context(ctx: context::ContextBudget) -> Self {
        Self {
            max_passages: ctx.max_passages,
            max_chars: ctx.retrieval_chars,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct PaperMeta {
    pub title: String,
    pub translated_title: String,
    pub authors: String,
    pub venue: String,
    pub year: Option<u64>,
    pub abstract_text: String,
    pub folder: String,
}

/// Merge `catalog.json` with local user overrides in `workspace.sqlite3`
/// (`library.state.metadata` and `library.state.added`) so agents always see
/// up-to-date titles, authors, venues, years and abstracts.
pub fn paper_metadata(app: &Runtime, ids: &[String]) -> HashMap<String, PaperMeta> {
    let wanted: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
    let mut map: HashMap<String, PaperMeta> = HashMap::new();

    let mut ingest = |p: &Value, overwrite: bool| {
        let id = string(p, "id");
        if id.is_empty() || !wanted.contains(id.as_str()) {
            return;
        }
        if !overwrite && map.contains_key(&id) {
            return;
        }
        map.insert(
            id,
            PaperMeta {
                title: clip(&string(p, "title"), 240),
                translated_title: clip(&string(p, "translatedTitle"), 200),
                authors: clip(&string(p, "authors"), 240),
                venue: clip(&string(p, "venue"), 120),
                year: p["year"].as_u64().filter(|y| *y > 0),
                abstract_text: clip(&string(p, "abstract"), 1200),
                folder: clip(&string(p, "folder"), 240),
            },
        );
    };

    if let Ok(catalog) = app.catalog()
        && let Some(papers) = catalog["papers"].as_array()
    {
        for p in papers {
            ingest(p, true);
        }
    }

    if let Ok(conn) = workspace::db(app)
        && let Ok(Some(raw)) = conn
            .query_row(
                "SELECT value FROM records WHERE name='library.state'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
        && let Ok(state) = serde_json::from_str::<Value>(&raw)
    {
        if let Some(added) = state["added"].as_array() {
            for p in added {
                ingest(p, false);
            }
        }
        if let Some(patches) = state["metadata"].as_object() {
            for (id, patch) in patches {
                if !wanted.contains(id.as_str()) {
                    continue;
                }
                let entry = map.entry(id.clone()).or_default();
                if let Some(v) = patch["title"].as_str().filter(|s| !s.trim().is_empty()) {
                    entry.title = clip(v.trim(), 240);
                }
                if let Some(v) = patch["translatedTitle"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                {
                    entry.translated_title = clip(v.trim(), 200);
                }
                if let Some(v) = patch["authors"].as_str().filter(|s| !s.trim().is_empty()) {
                    entry.authors = clip(v.trim(), 240);
                }
                if let Some(v) = patch["venue"].as_str().filter(|s| !s.trim().is_empty()) {
                    entry.venue = clip(v.trim(), 120);
                }
                if let Some(y) = patch["year"].as_u64().filter(|y| *y > 0) {
                    entry.year = Some(y);
                }
                if let Some(v) = patch["abstract"].as_str().filter(|s| !s.trim().is_empty()) {
                    entry.abstract_text = clip(v.trim(), 1200);
                }
            }
        }
    }
    map
}

pub struct Query {
    terms: Vec<(String, usize)>,
    pub requested: BTreeSet<u32>,
    pub docs: BTreeSet<usize>,
}
impl Query {
    pub fn new(question: &str, history: &Value, expanded: &Value) -> Self {
        let mut terms = Vec::new();
        let mut add = |word: &str, weight| {
            let w = word.trim().to_lowercase();
            let n = w.chars().count();
            if (2..=70).contains(&n)
                && !matches!(
                    w.as_str(),
                    "the"
                        | "for"
                        | "and"
                        | "from"
                        | "how"
                        | "what"
                        | "why"
                        | "are"
                        | "this"
                        | "these"
                        | "paper"
                        | "papers"
                        | "compare"
                        | "with"
                        | "about"
                        | "please"
                        | "which"
                        | "does"
                        | "that"
                        | "into"
                        | "请问"
                        | "论文"
                )
                && !terms.iter().any(|(term, _)| term == &w)
                && terms.len() < 32
            {
                terms.push((w, weight))
            }
        };
        if let Some(words) = expanded["terms"].as_array() {
            for word in words.iter().take(10).filter_map(Value::as_str) {
                add(word, 5)
            }
        }
        // Match common Chinese reading questions to English section headings
        // locally, even for a single paper with no model-assisted query plan.
        for (cue, words) in [
            ("消融", "ablation"),
            ("实验", "experiment evaluation"),
            ("基线", "baseline"),
            ("对比", "comparison"),
            ("性能", "performance"),
            ("结果", "results"),
            ("数据集", "dataset benchmark"),
            ("局限", "limitation"),
            ("不足", "limitation"),
            ("结论", "conclusion"),
            ("方法", "method approach"),
            ("复杂度", "complexity"),
            ("贡献", "contribution"),
            ("摘要", "abstract"),
            ("创新", "novel contribution"),
            ("相关工作", "related work"),
            ("讨论", "discussion"),
            ("证明", "proof"),
            ("训练", "training"),
            ("损失", "loss"),
            ("附录", "appendix"),
        ] {
            if question.contains(cue) {
                for word in words.split_whitespace() {
                    add(word, 5)
                }
            }
        }
        let last = history
            .as_array()
            .and_then(|h| h.iter().rev().find(|m| m["role"] == "user"))
            .map(|m| string(m, "content"))
            .unwrap_or_default();
        for (text, weight) in [(question, 6), (last.as_str(), 2)] {
            for word in text.split(|c: char| !c.is_alphanumeric() && c != '-') {
                add(word, weight);
                if word.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
                    for word in word.split(|c: char| !c.is_ascii_alphanumeric()) {
                        add(word, weight)
                    }
                    for pair in word.chars().collect::<Vec<_>>().windows(2).take(10) {
                        add(&pair.iter().collect::<String>(), weight / 2)
                    }
                }
            }
        }
        let requested = Regex::new(
            r"(?i)(?:第\s*|pages?\s*|\bp(?:\.\s*|\s+))([0-9]{1,6})(?:\s*[-–至到]\s*([0-9]{1,6}))?\s*页?",
        )
        .unwrap()
        .captures_iter(question)
        .filter(|c| !c[0].starts_with('第') || c[0].ends_with('页'))
        .flat_map(|c| {
            let n = c[1].parse::<u32>().unwrap();
            let end = c
                .get(2)
                .map(|m| m.as_str().parse::<u32>().unwrap())
                .unwrap_or(n);
            n..=end.min(n + 19)
        })
        .collect();
        let docs = Regex::new(r"\[([0-9]{1,5})\]|第\s*([0-9]{1,5})\s*篇")
            .unwrap()
            .captures_iter(question)
            .filter_map(|c| {
                c.get(1)
                    .or_else(|| c.get(2))
                    .and_then(|m| m.as_str().parse().ok())
            })
            .collect();
        Self {
            terms,
            requested,
            docs,
        }
    }
    pub fn score(&self, lower: &str) -> usize {
        self.terms
            .iter()
            .map(|(term, w)| {
                let n = lower.matches(term).take(5).count();
                if n == 0 { 0 } else { w * (n + 4) }
            })
            .sum()
    }
}
#[derive(Debug)]
struct Hit {
    doc: usize,
    page: u32,
    pos: usize,
    score: usize,
    text: String,
}
fn retain(hits: &mut Vec<Hit>, item: Hit, limit: usize) {
    let i = hits.partition_point(|other| other.score >= item.score);
    if i < limit {
        hits.insert(i, item);
        hits.truncate(limit);
    }
}
fn rank_page(
    hits: &mut Vec<Hit>,
    query: &Query,
    doc: usize,
    title_score: usize,
    page: u32,
    text: &str,
    limit: usize,
) {
    let chars: Vec<_> = text.chars().collect();
    for pos in (0..chars.len()).step_by(CHUNK - 160) {
        let end = (pos + CHUNK).min(chars.len());
        let text: String = chars[pos..end].iter().collect();
        let lower = text.to_lowercase();
        let mut score = query.score(&lower) + title_score;
        if page == 1 && pos == 0 {
            score += 12
        }
        if [
            "abstract",
            "conclusion",
            "discussion",
            "results",
            "结论",
            "摘要",
        ]
        .iter()
        .any(|s| lower.contains(s))
        {
            score += 6
        }
        if query.requested.contains(&page) {
            score += 10000
        }
        if query.docs.contains(&doc) {
            score += 20000
        }
        retain(
            hits,
            Hit {
                doc,
                page,
                pos,
                score,
                text,
            },
            limit,
        );
        if end == chars.len() {
            break;
        }
    }
}
pub struct Material {
    pub docs: Vec<Value>,
    pub context: Value,
    pub ledger: context::PageLedger,
}

pub fn gather_with_budget(
    app: &Runtime,
    ids: &[String],
    query: Query,
    budget: Budget,
    cards: &HashMap<String, Value>,
    cancel: &CancellationToken,
    progress: impl Fn(usize),
) -> Result<Material> {
    let limit = budget.max_passages.max(1);
    let mut cache = search::Pages::open(app)?;
    let meta = paper_metadata(app, ids);
    let focus: BTreeSet<_> = query
        .docs
        .iter()
        .copied()
        .filter(|n| (1..=ids.len()).contains(n))
        .collect();
    if !query.docs.is_empty() && focus.is_empty() && ids.len() > 1 {
        return Err(bad("所选范围内没有这一篇，请核对文献编号"));
    }
    let mut leaders = vec![];
    let mut more = vec![];
    let mut unavailable = 0;
    let mut pages = 0;
    for (index, id) in ids.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(err(409, "已停止检索"));
        }
        let mut hits = vec![];
        let weight = meta
            .get(id)
            .map_or(0, |m| query.score(&m.title.to_lowercase()) * 2);
        let outcome = cache.visit(app, id, cancel, |page, text| {
            pages += 1;
            if !text.trim().is_empty() {
                rank_page(&mut hits, &query, index + 1, weight, page, &text, limit)
            }
        });
        if let Err(e) = outcome
            && (e.0 >= 500 || e.0 == 409)
        {
            return Err(e);
        }
        if hits.is_empty() {
            unavailable += 1;
        } else if focus.is_empty() || focus.contains(&(index + 1)) {
            if !query.requested.is_empty() {
                hits.retain(|h| query.requested.contains(&h.page));
                if hits.is_empty() {
                    progress(index + 1);
                    continue;
                }
            }
            retain(&mut leaders, hits.remove(0), limit);
            for hit in hits {
                retain(&mut more, hit, limit)
            }
        }
        progress(index + 1);
    }
    if leaders.is_empty() && !query.requested.is_empty() {
        return Err(bad("指定的 PDF 页码没有可读正文，请核对页码或放宽范围"));
    }
    if leaders.is_empty() {
        return Err(bad("没有可读取的正文，请检查文件并为扫描件完成 OCR"));
    }
    // Diversify across documents first, then allocate remaining budget to deeper hits.
    let quota = if ids.len() <= limit {
        ids.len()
    } else {
        (limit * 6 / 10).max(12).min(limit)
    };
    let mut pool = leaders.split_off(quota.min(leaders.len()));
    for hit in more {
        retain(&mut pool, hit, limit)
    }
    leaders.extend(pool.into_iter().take(limit.saturating_sub(leaders.len())));

    // Respect the model's dynamic character budget while keeping at least the top hit.
    let mut selected = Vec::new();
    let mut used_chars = 0usize;
    for h in leaders {
        let len = h.text.chars().count();
        if !selected.is_empty() && used_chars + len > budget.max_chars {
            continue;
        }
        used_chars += len;
        selected.push(h);
    }
    selected.sort_by_key(|h| (h.doc, h.page, h.pos));

    let mut by_doc: BTreeMap<usize, Vec<Value>> = BTreeMap::new();
    let mut ledger: context::PageLedger = HashMap::new();
    let mut characters = 0;
    for h in selected {
        characters += h.text.chars().count();
        let entry = ledger.entry((h.doc, h.page)).or_default();
        if !entry.is_empty() {
            entry.push('\n');
        }
        entry.push_str(&h.text);
        by_doc
            .entry(h.doc)
            .or_default()
            .push(json!({"page":h.page,"text":h.text}));
    }
    let mut docs = vec![];
    let mut sources = vec![];
    for (doc, passages) in by_doc {
        let id = &ids[doc - 1];
        let numbers: BTreeSet<_> = passages.iter().filter_map(|v| v["page"].as_u64()).collect();
        sources.push(json!({"doc":doc,"id":id,"pages":numbers}));
        let mut record = json!({
            "doc": doc,
            "title": meta.get(id).map(|m| m.title.as_str()).unwrap_or(""),
            "pages": passages
        });
        if let Some(card) = cards.get(id) {
            record["roadmapCard"] = card.clone();
        }
        docs.push(record);
    }
    let context = json!({
        "scanned": ids.len(),
        "unavailable": unavailable,
        "pages": pages,
        "characters": characters,
        "sources": sources
    });
    Ok(Material {
        docs,
        context,
        ledger,
    })
}

/// Scoped tool helper: search selected papers (or a subset of doc indices) and
/// return ranked page excerpts bounded by `max_hits` & `max_chars`.
pub struct SearchOutcome {
    pub payload: Value,
    pub scanned_pages: usize,
    pub unavailable: usize,
    pub hits: Vec<(usize, u32, String)>,
}

pub fn search_scoped(
    app: &Runtime,
    ids: &[String],
    query_text: &str,
    doc_filter: Option<&[usize]>,
    max_hits: usize,
    max_chars: usize,
    cancel: &CancellationToken,
) -> Result<SearchOutcome> {
    let limit = max_hits.clamp(1, 40);
    let query = Query::new(query_text, &Value::Null, &Value::Null);
    let mut cache = search::Pages::open(app)?;
    let meta = paper_metadata(app, ids);

    let targets: Vec<usize> = match doc_filter {
        Some(list) if !list.is_empty() => {
            let set: BTreeSet<usize> = list
                .iter()
                .copied()
                .filter(|d| (1..=ids.len()).contains(d))
                .collect();
            if set.is_empty() {
                return Err(bad("指定的文献编号超出当前所选范围"));
            }
            set.into_iter().collect()
        }
        _ => (1..=ids.len()).collect(),
    };

    let mut hits = Vec::new();
    let mut scanned_pages = 0usize;
    let mut unavailable = 0usize;
    for doc in targets {
        if cancel.is_cancelled() {
            return Err(err(409, "已停止检索"));
        }
        let id = &ids[doc - 1];
        let title_weight = meta
            .get(id)
            .map_or(0, |m| query.score(&m.title.to_lowercase()) * 2);
        let mut doc_hits = Vec::new();
        let outcome = cache.visit(app, id, cancel, |page, text| {
            scanned_pages += 1;
            if !text.trim().is_empty() {
                rank_page(&mut doc_hits, &query, doc, title_weight, page, &text, limit);
            }
        });
        if let Err(e) = outcome
            && (e.0 >= 500 || e.0 == 409)
        {
            return Err(e);
        }
        if doc_hits.is_empty() {
            unavailable += 1;
            continue;
        }
        if !query.requested.is_empty() {
            doc_hits.retain(|h| query.requested.contains(&h.page));
        }
        for h in doc_hits.into_iter().take(4) {
            retain(&mut hits, h, limit);
        }
    }

    let mut out_hits = Vec::new();
    let mut kept = Vec::new();
    let mut used = 0usize;
    for h in hits {
        let len = h.text.chars().count();
        if !kept.is_empty() && used + len > max_chars {
            break;
        }
        used += len;
        let id = &ids[h.doc - 1];
        out_hits.push(json!({
            "doc": h.doc,
            "title": meta.get(id).map(|m| m.title.as_str()).unwrap_or(""),
            "page": h.page,
            "text": h.text
        }));
        kept.push((h.doc, h.page, h.text));
    }
    Ok(SearchOutcome {
        payload: json!({
            "query": query_text,
            "scannedPages": scanned_pages,
            "hits": out_hits
        }),
        scanned_pages,
        unavailable,
        hits: kept,
    })
}

pub type PageEntry = (usize, u32, String);

/// Scoped tool helper: read specific PDF pages for one selected paper `doc` (1-based).
pub fn read_pages_scoped(
    app: &Runtime,
    ids: &[String],
    doc: usize,
    pages: &[u32],
    max_chars: usize,
) -> Result<(Value, Vec<PageEntry>)> {
    if !(1..=ids.len()).contains(&doc) {
        return Err(bad("文献编号超出当前所选范围"));
    }
    let id = &ids[doc - 1];
    let path = app.paper(id, true)?;
    let meta = paper_metadata(app, std::slice::from_ref(id));
    let title = meta.get(id).map(|m| m.title.as_str()).unwrap_or("");

    let unique_pages: BTreeSet<u32> = pages.iter().copied().filter(|p| *p >= 1).take(6).collect();
    if unique_pages.is_empty() {
        return Err(bad("请提供至少一个有效页码"));
    }
    let per_page_cap = (max_chars / unique_pages.len()).clamp(2_000, 16_000);
    let mut page_entries = Vec::new();
    let mut ledger_entries = Vec::new();
    let mut total_pages = 0u64;
    for p in unique_pages {
        let data = pdf::read_page(&path, p)?;
        total_pages = data["total"].as_u64().unwrap_or(total_pages);
        let text = clip(&string(&data, "text"), per_page_cap);
        page_entries.push(json!({"page": p, "text": text}));
        ledger_entries.push((doc, p, text));
    }
    Ok((
        json!({
            "doc": doc,
            "title": title,
            "totalPages": total_pages,
            "pages": page_entries
        }),
        ledger_entries,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chinese_query_finds_english_sections_without_query_planning() {
        let query = Query::new(
            "消融实验用了哪些数据集，结果如何？",
            &Value::Null,
            &Value::Null,
        );
        assert!(
            query.score("ablation experiments and benchmark results")
                > query.score("related work and introduction")
        );
    }
    #[test]
    fn deep_page_or_explicit_paper_beats_opening_pages() {
        let q = Query::new(
            "请解释第 118 页 [9]",
            &Value::Null,
            &json!({"terms":["semantic search"]}),
        );
        let mut hits = vec![];
        for p in 1..=180 {
            rank_page(&mut hits, &q, 9, 0, p, "abstract and introduction", 32);
        }
        rank_page(&mut hits, &q, 1, 0, 118, "semantic search", 32);
        assert_eq!((hits[0].doc, hits[0].page), (9, 118));
        assert_eq!(hits.len(), 32);
    }
    #[test]
    fn finds_terms_in_the_middle_of_a_long_page() {
        let q = Query::new("compare retrieval", &Value::Null, &Value::Null);
        let mut hits = vec![];
        rank_page(
            &mut hits,
            &q,
            1,
            0,
            1,
            &format!("{}retrieval{}", "中".repeat(25000), "尾".repeat(25000)),
            20,
        );
        assert!(hits[0].text.contains("retrieval"));
    }
}
