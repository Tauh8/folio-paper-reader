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
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Mark {
    pub id: Uuid,
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default = "yellow")]
    pub color: String,
    pub segments: Vec<Segment>,
    #[serde(default)]
    pub revision: u64,
}
impl Mark {
    fn valid(&self) -> bool {
        (1..=128).contains(&self.segments.len())
            && self.segments.iter().all(Segment::valid)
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
                "highlight" => self.segments.iter().all(|s| !s.rects.is_empty()),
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
    mut mark: Option<Mark>,
    assistant: Option<&CancellationToken>,
) -> Result<Value> {
    if expected == u64::MAX || mark.as_ref().is_some_and(|m| !m.valid()) {
        return Err(bad("无效的批注内容或选区"));
    }
    let path = app.paper(pid, true)?;
    let _lock = app.lock(pid)?;
    let mut writer = IncrementalDocument::load(&path)?;
    let mut entries = records(writer.get_prev_documents())?;
    let deleted = json!({"deleted":id});
    if let Some(old) = entries.remove(&id) {
        if assistant.is_some() {
            return Ok(old);
        }
        if old["revision"] == expected + 1
            && let Some(new) = &mark
        {
            let mut retry = json!(new);
            retry["revision"] = json!(expected + 1);
            if retry.as_object().unwrap().iter().all(|(k, v)| old[k] == *v) {
                return Ok(old);
            }
        }
        if old["revision"] != expected {
            return Err(err(409, "批注已在其他窗口更新，请重新选择"));
        }
    } else if mark.is_none() {
        return Ok(deleted);
    } else if expected != 0 {
        return Err(err(409, "原批注已被删除"));
    }
    let pages = writer.get_prev_documents().get_pages();
    let mut result = deleted;
    let mut margin = Value::Null;
    if let Some(m) = &mut mark {
        if m.segments.iter().any(|s| !pages.contains_key(&s.page)) {
            return Err(bad("页码超出文献范围"));
        }
        m.revision = expected + 1;
        margin = appearance::margin(&path, m, &entries.into_values().collect::<Vec<_>>())?;
        result = json!(m);
        result["margin"] = margin.clone();
    }
    for (&n, &page) in &pages {
        let doc = writer.get_prev_documents();
        let mut objects = annotations(doc, page)?;
        let count = objects.len();
        objects.retain(|obj| metadata(doc, obj).is_none_or(|(k, _)| k != id));
        let mut touched = objects.len() != count;
        if let Some(m) = &mark {
            for (index, _) in m.segments.iter().enumerate().filter(|(_, s)| s.page == n) {
                let (space, _) = pdf::geometry(&path, n, false)?;
                objects.push(appearance::add(
                    &mut writer.new_document,
                    space,
                    m,
                    index,
                    &margin,
                    false,
                )?);
                if index == 0 && !margin.is_null() {
                    objects.push(appearance::add(
                        &mut writer.new_document,
                        space,
                        m,
                        index,
                        &margin,
                        true,
                    )?)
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
        || saved.contains_key(&id) != mark.is_some()
        || mark.as_ref().is_some_and(|m| {
            saved[&id]["segments"].as_array().map(Vec::len) != Some(m.segments.len())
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
    Ok(result)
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
