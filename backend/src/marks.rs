//! The PDF remains the source of truth. Append incremental objects to a
//! temporary copy, verify them, then atomically publish under a document lock.
use super::*;
use axum::extract::Query;
use lopdf::{Document, IncrementalDocument, Object, ObjectId, decode_text_string};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Segment {
    pub page: u32,
    #[serde(default)]
    pub rects: Vec<[f64; 4]>,
    #[serde(default)]
    pub points: Vec<[f64; 2]>,
}
impl Segment {
    pub fn valid(&self) -> bool {
        self.page > 0
            && self.rects.len() <= 2500
            && self.points.len() <= 12000
            && self.rects.iter().all(|r| r[0] < r[2] && r[1] < r[3])
            && self
                .rects
                .iter()
                .flatten()
                .chain(self.points.iter().flatten())
                .all(|n| (0.0..=1.0).contains(n))
    }
}
fn yellow() -> String {
    "#f4d46a".into()
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Placement {
    Margin,
    Pin,
}
pub fn pen_width() -> f64 {
    1.7
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Mark {
    pub id: Uuid,
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default = "yellow")]
    pub color: String,
    #[serde(default = "pen_width")]
    pub width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<Placement>,
    pub segments: Vec<Segment>,
    #[serde(default)]
    pub revision: u64,
}
impl Mark {
    fn valid(&self) -> bool {
        (1..=128).contains(&self.segments.len())
            && self.segments.iter().all(Segment::valid)
            && (0.5..=12.).contains(&self.width)
            && self.color.len() == 7
            && self.color.starts_with('#')
            && self.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
            && self.text.chars().count() <= 24000
            && self.quote.chars().count() <= 18000
            && match self.kind.as_str() {
                "label" => {
                    self.segments.len() == 1
                        && self.segments[0].rects.len() == 1
                        && !self.text.trim().is_empty()
                        && self.text.chars().count() <= 100
                }
                "ink" => self.segments.iter().all(|s| s.points.len() >= 2),
                "highlight" | "underline" | "strike" => {
                    self.segments.iter().all(|s| !s.rects.is_empty())
                }
                _ => false,
            }
    }
}
fn annotations(doc: &Document, page: ObjectId) -> Result<Vec<Object>> {
    let pg = doc.get_dictionary(page)?;
    if let Ok(a) = pg.get(b"Annots") {
        let (_, obj) = doc.dereference(a)?;
        if !matches!(obj, Object::Null) {
            return Ok(obj.as_array()?.clone());
        }
    }
    Ok(vec![])
}
fn metadata(doc: &Document, obj: &Object) -> Option<(Uuid, Option<Value>)> {
    let dict = doc.dereference(obj).ok()?.1.as_dict().ok()?;
    if let Ok(v) = dict.get(b"FolioMarginOf") {
        return Some((decode_text_string(v).ok()?.parse().ok()?, None));
    }
    let s = decode_text_string(dict.get(b"Qingjing").ok()?).ok()?;
    let mut data: Value = serde_json::from_str(&s).ok()?;
    data.as_object()?;
    data["segments"] = json!([data["segment"]]);
    let mark: Mark = serde_json::from_value(data.clone()).ok()?;
    if !mark.valid() {
        return None;
    }
    let mut normalized = json!(mark);
    if let Some(m) = data.get("margin")
        && (m.is_null()
            || m["page"].is_u64()
                && m["lines"]
                    .as_array()
                    .is_some_and(|a| a.iter().all(Value::is_string))
                && m["font"].as_f64().is_some_and(|n| n > 0. && n <= 1.)
                && serde_json::from_value::<[f64; 4]>(m["rect"].clone()).is_ok())
    {
        normalized["margin"] = m.clone()
    }
    Some((mark.id, Some(normalized)))
}
fn records(doc: &Document) -> Result<BTreeMap<Uuid, Value>> {
    if doc.is_encrypted() {
        return Err(bad("请先解锁 PDF"));
    }
    let mut found = BTreeMap::<Uuid, Value>::new();
    for page in doc.get_pages().into_values() {
        for obj in annotations(doc, page)? {
            if let Some((id, Some(m))) = metadata(doc, &obj) {
                if let Some(old) = found.get_mut(&id) {
                    old["segments"]
                        .as_array_mut()
                        .unwrap()
                        .push(m["segments"][0].clone())
                } else {
                    found.insert(id, m);
                }
            }
        }
    }
    Ok(found)
}
pub async fn list(State(app): State<App>, Path(pid): Path<String>) -> Result<Json<Value>> {
    blocking(move || {
        let path = app.paper(&pid, true)?;
        let _lock = app.lock(&pid)?;
        let mut marks: Vec<_> = records(&Document::load(&path)?)?.into_values().collect();
        for i in 0..marks.len() {
            if marks[i].get("margin").is_none()
                && let Ok(mark) = serde_json::from_value::<Mark>(marks[i].clone())
                && mark.valid()
            {
                marks[i]["margin"] = appearance::margin(&path, &mark, &marks)?;
            }
        }
        let desktop = app.desktop.then_some(match env::consts::OS {
            "macos" => "Darwin",
            "windows" => "Windows",
            _ => "Linux",
        });
        Ok(Json(json!({
            "marks":marks, "desktop":desktop,
            "source":app.source_path(&pid).is_some(),
            "version":library::version(&path)?
        })))
    })
    .await
}
pub async fn save(
    State(app): State<App>,
    Path((pid, id)): Path<(String, Uuid)>,
    Json(mark): Json<Mark>,
) -> Result<Json<Value>> {
    if mark.id != id {
        return Err(err(400, "批注标识不一致"));
    }
    blocking(move || write(&app, &pid, id, mark.revision, Some(mark), None).map(Json)).await
}
#[derive(Deserialize)]
pub struct Revision {
    revision: u64,
}
pub async fn remove(
    State(app): State<App>,
    Path((pid, id)): Path<(String, Uuid)>,
    Query(q): Query<Revision>,
) -> Result<Json<Value>> {
    blocking(move || write(&app, &pid, id, q.revision, None, None).map(Json)).await
}
pub fn write(
    app: &App,
    pid: &str,
    id: Uuid,
    expected: u64,
    mark: Option<Mark>,
    assistant: Option<&CancellationToken>,
) -> Result<Value> {
    let change = Change {
        id,
        revision: expected,
        mark,
    };
    Ok(apply(app, pid, vec![change], assistant, true)?.remove(0))
}

#[derive(Deserialize)]
pub struct Change {
    id: Uuid,
    revision: u64,
    mark: Option<Mark>,
}

// An eraser sweep and its undo each publish exactly one PDF. A stale
// revision anywhere in the gesture leaves every other stroke intact.
pub async fn batch(
    State(app): State<App>,
    Path(pid): Path<String>,
    Json(changes): Json<Vec<Change>>,
) -> Result<Json<Vec<Value>>> {
    blocking(move || apply(&app, &pid, changes, None, false).map(Json)).await
}

fn apply(
    app: &App,
    pid: &str,
    mut changes: Vec<Change>,
    assistant: Option<&CancellationToken>,
    single: bool,
) -> Result<Vec<Value>> {
    let mut ids = std::collections::BTreeSet::new();
    if !(1..=512).contains(&changes.len())
        || changes.iter().any(|c| {
            c.revision == u64::MAX
                || !ids.insert(c.id)
                || c.mark
                    .as_ref()
                    .is_some_and(|m| !m.valid() || m.id != c.id || m.revision != c.revision)
        })
    {
        return Err(bad("无效的批注内容或选区"));
    }
    let path = app.paper(pid, true)?;
    let _gate = app.storage.read().unwrap();
    let _lock = app.lock(pid)?;
    let mut writer = IncrementalDocument::load(&path)?;
    let mut entries = records(writer.get_prev_documents())?;
    let pages = writer.get_prev_documents().get_pages();
    for Change { id, revision, mark } in &mut changes {
        if let Some(old) = entries.remove(id) {
            if assistant.is_some() {
                return Ok(vec![old]);
            }
            if single
                && old["revision"] == *revision + 1
                && let Some(new) = &mark
            {
                let mut retry = json!(new);
                retry["revision"] = json!(*revision + 1);
                if retry.as_object().unwrap().iter().all(|(k, v)| old[k] == *v) {
                    return Ok(vec![old]);
                }
            }
            if old["revision"] != *revision {
                return Err(err(409, "批注已在其他窗口更新，请重新选择"));
            }
        } else if single && mark.is_none() {
            return Ok(vec![json!({"deleted":id})]);
        } else if *revision != 0 || mark.is_none() {
            return Err(err(409, "原批注已被删除"));
        }
        if let Some(m) = mark {
            if m.segments.iter().any(|s| !pages.contains_key(&s.page)) {
                return Err(bad("页码超出文献范围"));
            }
            m.revision += 1;
        }
    }
    let mut existing = entries.into_values().collect::<Vec<_>>();
    let mut results = Vec::with_capacity(changes.len());
    // Reserve all new strokes before placing margin text.
    existing.extend(
        changes
            .iter()
            .filter_map(|c| c.mark.as_ref().map(|m| json!(m))),
    );
    for change in &changes {
        if let Some(m) = &change.mark {
            let mut saved = json!(m);
            saved["margin"] = appearance::margin(&path, m, &existing)?;
            if !saved["margin"].is_null() {
                existing.push(json!({"margin":saved["margin"]}));
            }
            results.push(saved);
        } else {
            results.push(json!({"deleted":change.id}));
        }
    }
    for (&n, &page) in &pages {
        let doc = writer.get_prev_documents();
        let mut objects = annotations(doc, page)?;
        let count = objects.len();
        objects.retain(|obj| metadata(doc, obj).is_none_or(|(k, _)| !ids.contains(&k)));
        let mut touched = objects.len() != count;
        let mut geometry = None;
        for (change, result) in changes.iter().zip(&results) {
            let Some(m) = &change.mark else { continue };
            let margin = &result["margin"];
            for (index, _) in m.segments.iter().enumerate().filter(|(_, s)| s.page == n) {
                let space = match geometry {
                    Some(s) => s,
                    None => *geometry.insert(pdf::geometry(&path, n, false)?.0),
                };
                objects.push(appearance::add(
                    &mut writer.new_document,
                    space,
                    m,
                    index,
                    margin,
                    false,
                )?);
                if index == 0 && !margin.is_null() {
                    objects.push(appearance::add(
                        &mut writer.new_document,
                        space,
                        m,
                        index,
                        margin,
                        true,
                    )?);
                }
                touched = true;
            }
        }
        if touched {
            writer.opt_clone_object_to_new_document(page)?;
            writer
                .new_document
                .get_dictionary_mut(page)?
                .set("Annots", Object::Array(objects));
        }
    }
    let mut tmp = NamedTempFile::new_in(path.parent().unwrap())?;
    writer.save_to(&mut tmp)?;
    tmp.as_file()
        .set_permissions(path.metadata()?.permissions())?;
    tmp.as_file().sync_all()?;
    let check = Document::load(tmp.path())?;
    let saved = records(&check)?;
    if check.get_pages().len() != pages.len()
        || changes.iter().any(|c| match &c.mark {
            Some(m) => saved.get(&c.id).is_none_or(|row| {
                row["revision"] != m.revision
                    || row["segments"].as_array().map(Vec::len) != Some(m.segments.len())
            }),
            None => saved.contains_key(&c.id),
        })
        || pdf::inspect(tmp.path())?.0 as usize != pages.len()
    {
        return Err(bad("批注校验失败，已保留原文件"));
    }
    let backup = app.original(pid);
    if !backup.exists() {
        let mut original = NamedTempFile::new_in(backup.parent().unwrap())?;
        original.write_all(writer.get_prev_documents_bytes())?;
        original.as_file().sync_all()?;
        original.persist_noclobber(backup).map_err(|e| e.error)?;
    }
    if assistant.is_some_and(CancellationToken::is_cancelled) {
        return Err(err(409, "回答已停止"));
    }
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn note_geometry_is_stable_after_json_round_trip() {
        let value = json!({"rect":[0.005,0.1,0.09833333333333334,0.12000000000000001]});
        assert_eq!(
            serde_json::from_str::<Value>(&value.to_string()).unwrap(),
            value
        );
    }
    #[test]
    fn malformed_or_out_of_page_marks_are_rejected() {
        for rect in [
            [0., 0., 1.1, 0.4],
            [0.2, 0.3, 0.2, 0.8],
            [0.2, 0.7, 0.6, 0.4],
        ] {
            assert!(
                !Segment {
                    page: 1,
                    rects: vec![rect],
                    points: vec![]
                }
                .valid()
            );
        }
    }
}
