//! Local, bounded multi-document retrieval. Document numbers are fixed by the
//! user's selection; neither search terms nor model responses can add papers.
use super::*;
use regex::Regex;
use std::collections::{BTreeMap, BTreeSet};

const CHUNK: usize = 1500;
const LIMIT: usize = 20;
pub struct Query {
    terms: Vec<(String, usize)>,
    requested: BTreeSet<u32>,
    docs: BTreeSet<usize>,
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
    fn score(&self, lower: &str) -> usize {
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
fn retain(hits: &mut Vec<Hit>, item: Hit) {
    let i = hits.partition_point(|other| other.score >= item.score);
    if i < LIMIT {
        hits.insert(i, item);
        hits.truncate(LIMIT);
    }
}
fn rank_page(
    hits: &mut Vec<Hit>,
    query: &Query,
    doc: usize,
    title_score: usize,
    page: u32,
    text: &str,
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
        );
        if end == chars.len() {
            break;
        }
    }
}
pub struct Material {
    pub docs: Vec<Value>,
    pub context: Value,
}
pub fn gather(
    app: &Runtime,
    ids: &[String],
    query: Query,
    cancel: &CancellationToken,
    progress: impl Fn(usize),
) -> Result<Material> {
    let mut cache = search::Pages::open(app)?;
    let catalog = app.catalog()?;
    let titles: HashMap<_, _> = catalog["papers"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| (string(p, "id"), clip(&string(p, "title"), 240)))
        .collect();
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
        let weight = titles
            .get(id)
            .map_or(0, |t| query.score(&t.to_lowercase()) * 2);
        let outcome = cache.visit(app, id, cancel, |page, text| {
            pages += 1;
            if !text.trim().is_empty() {
                rank_page(&mut hits, &query, index + 1, weight, page, &text)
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
            retain(&mut leaders, hits.remove(0));
            for hit in hits {
                retain(&mut more, hit)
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
    // Diversify by document before spending the remaining budget on deeper hits.
    let quota = if ids.len() <= LIMIT { ids.len() } else { 12 };
    let mut pool = leaders.split_off(quota.min(leaders.len()));
    for hit in more {
        retain(&mut pool, hit)
    }
    leaders.extend(pool.into_iter().take(LIMIT - leaders.len()));
    leaders.sort_by_key(|h| (h.doc, h.page, h.pos));
    let mut by_doc: BTreeMap<usize, Vec<Value>> = BTreeMap::new();
    let mut characters = 0;
    for h in leaders {
        characters += h.text.chars().count();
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
        docs.push(json!({"doc":doc,"title":titles.get(id),"pages":passages}));
    }
    let context = json!({"scanned":ids.len(),"unavailable":unavailable,"pages":pages,"characters":characters,"sources":sources});
    Ok(Material { docs, context })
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
            rank_page(&mut hits, &q, 9, 0, p, "abstract and introduction");
        }
        rank_page(&mut hits, &q, 1, 0, 118, "semantic search");
        assert_eq!((hits[0].doc, hits[0].page), (9, 118));
        assert_eq!(hits.len(), LIMIT);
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
        );
        assert!(hits[0].text.contains("retrieval"));
    }
}
