//! Persistent full-text Markdown conversion, extracted figure PNG storage,
//! and Markdown+images ZIP export for each paper under `state/translations/<pid>/`.
use super::*;
use axum::{body::Bytes, extract::Query};

fn is_safe_asset(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".png") else {
        return false;
    };
    !stem.is_empty()
        && stem.len() <= 76
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn dir_for(app: &Runtime, pid: &str) -> PathBuf {
    app.state.join("translations").join(pid)
}

pub async fn get_doc(State(app): State<App>, Path(pid): Path<String>) -> Result<Json<Value>> {
    blocking(move || {
        let pdf_path = app.paper(&pid, true)?;
        let pdf_ver = library::version(&pdf_path)?;
        let doc_path = dir_for(&app, &pid).join("doc.json");
        if !doc_path.is_file() {
            return Ok(Json(json!({ "exists": false, "pdfVersion": pdf_ver })));
        }
        let Ok(stored) = serde_json::from_slice::<Value>(&fs::read(&doc_path)?) else {
            return Ok(Json(json!({ "exists": false, "pdfVersion": pdf_ver })));
        };
        if stored["pdfVersion"].as_str() != Some(pdf_ver.as_str()) || !stored["doc"].is_object() {
            return Ok(Json(json!({ "exists": false, "pdfVersion": pdf_ver })));
        }
        Ok(Json(json!({
            "exists": true,
            "pdfVersion": pdf_ver,
            "doc": stored["doc"]
        })))
    })
    .await
}

pub async fn save_doc(
    State(app): State<App>,
    Path(pid): Path<String>,
    Json(doc): Json<Value>,
) -> Result<Json<Value>> {
    blocking(move || {
        let pdf_path = app.paper(&pid, true)?;
        if !doc.is_object() || !doc["blocks"].is_array() {
            return Err(bad("全文翻译缓存格式无效"));
        }
        let pdf_ver = library::version(&pdf_path)?;
        let root = dir_for(&app, &pid);
        fs::create_dir_all(root.join("assets"))?;
        let payload = json!({
            "pdfVersion": pdf_ver,
            "doc": doc,
        });
        let bytes = serde_json::to_vec(&payload).unwrap();
        atomic(&root.join("doc.json"), &bytes)?;
        Ok(Json(json!({ "ok": true, "pdfVersion": pdf_ver })))
    })
    .await
}

pub async fn clear_doc(State(app): State<App>, Path(pid): Path<String>) -> Result<Json<Value>> {
    blocking(move || {
        app.paper(&pid, true)?;
        let root = dir_for(&app, &pid);
        if root.exists() {
            fs::remove_dir_all(&root)?;
        }
        Ok(Json(json!({ "ok": true })))
    })
    .await
}

pub async fn put_asset(
    State(app): State<App>,
    Path((pid, name)): Path<(String, String)>,
    body: Bytes,
) -> Result<Json<Value>> {
    blocking(move || {
        app.paper(&pid, true)?;
        if !is_safe_asset(&name) {
            return Err(bad("图片文件名无效"));
        }
        if body.len() < 8 || body.len() > 16 * 1024 * 1024 || &body[..8] != b"\x89PNG\r\n\x1a\n" {
            return Err(bad("仅支持有效的 PNG 图像（不超过 16 MB）"));
        }
        let assets = dir_for(&app, &pid).join("assets");
        fs::create_dir_all(&assets)?;
        atomic(&assets.join(&name), &body)?;
        Ok(Json(json!({
            "ok": true,
            "url": format!("/api/library/papers/{pid}/translation/assets/{name}")
        })))
    })
    .await
}

pub async fn get_asset(
    State(app): State<App>,
    Path((pid, name)): Path<(String, String)>,
) -> Result<Response> {
    let bytes = blocking(move || {
        app.paper(&pid, true)?;
        if !is_safe_asset(&name) {
            return Err(missing());
        }
        let path = dir_for(&app, &pid).join("assets").join(&name);
        if !path.is_file() || path.is_symlink() {
            return Err(missing());
        }
        Ok(fs::read(path)?)
    })
    .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        bytes,
    )
        .into_response())
}

fn serialize_markdown(doc: &Value, mode: &str, image_prefix: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let Some(blocks) = doc["blocks"].as_array() else {
        return String::new();
    };
    for block in blocks {
        if block["omitted"].as_bool() == Some(true) {
            continue;
        }
        let kind = block["kind"].as_str().unwrap_or("paragraph");
        let orig = block["text"].as_str().unwrap_or_default().trim();
        let trans = block["translation"].as_str().unwrap_or_default().trim();
        let page = block["page"].as_u64().unwrap_or(1);

        match kind {
            "figure" | "table" | "formula" => {
                if kind == "formula"
                    && let Some(latex) = block["formulaLatex"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                {
                    parts.push(format!("$$\n{latex}\n$$"));
                    continue;
                }
                if let Some(asset) = block["image"]["asset"]
                    .as_str()
                    .filter(|s| is_safe_asset(s))
                {
                    let alt: String = orig
                        .chars()
                        .map(|c| match c {
                            '[' | ']' | '\r' | '\n' => ' ',
                            _ => c,
                        })
                        .take(120)
                        .collect();
                    let alt = if alt.trim().is_empty() {
                        kind.to_owned()
                    } else {
                        alt.trim().to_owned()
                    };
                    parts.push(format!("![{alt}]({image_prefix}{asset})"));
                }
            }
            "title" => {
                let s = if mode == "original" || trans.is_empty() {
                    format!("# {orig}")
                } else if mode == "translated" {
                    format!("# {trans}")
                } else {
                    format!("# {orig}\n\n# {trans}")
                };
                if !s.trim().is_empty() {
                    parts.push(s);
                }
            }
            "meta" => {
                if !orig.is_empty() {
                    let lines: Vec<String> = orig
                        .lines()
                        .map(|l| l.trim())
                        .filter(|l| !l.is_empty())
                        .map(|l| format!("*{l}*"))
                        .collect();
                    if !lines.is_empty() {
                        parts.push(lines.join("  \n"));
                    }
                }
            }
            "heading" => {
                let level = block["level"].as_u64().unwrap_or(2).clamp(2, 4) as usize;
                let hashes = "#".repeat(level);
                let s = if mode == "original" || trans.is_empty() {
                    format!("{hashes} {orig}")
                } else if mode == "translated" {
                    format!("{hashes} {trans}")
                } else {
                    format!("{hashes} {orig}\n\n{hashes} {trans}")
                };
                if !s.trim().is_empty() {
                    parts.push(s);
                }
            }
            "caption" => {
                let s = if mode == "original" || trans.is_empty() {
                    format!("*{orig}*")
                } else if mode == "translated" {
                    format!("*{trans}*")
                } else {
                    format!("*{orig}*\n\n*{trans}*")
                };
                if !s.trim().is_empty() {
                    parts.push(s);
                }
            }
            "footnote" => {
                let s = if mode == "original" || trans.is_empty() {
                    format!("> **Footnote (p.{page}):** {orig}")
                } else if mode == "translated" {
                    format!("> **脚注（第 {page} 页）：** {trans}")
                } else {
                    format!("> **Footnote (p.{page}):** {orig}\n>\n> {trans}")
                };
                parts.push(s);
            }
            "reference" => {
                if !orig.is_empty() {
                    parts.push(format!("- {orig}"));
                }
            }
            _ => {
                let s = if mode == "original" || trans.is_empty() {
                    orig.to_owned()
                } else if mode == "translated" {
                    trans.to_owned()
                } else {
                    format!("{orig}\n\n{trans}")
                };
                if !s.trim().is_empty() {
                    parts.push(s);
                }
            }
        }
    }
    let mut out = parts.join("\n\n");
    out.push('\n');
    out
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                0xedb8_8320 ^ (crc >> 1)
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn build_zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let name_bytes = name.as_bytes();
        let offset = out.len() as u32;
        let crc = crc32(data);
        let size = data.len() as u32;
        let name_len = name_bytes.len() as u16;

        // Local file header (STORE + UTF-8 flag 0x0800)
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0x0800u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0x5421u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central directory header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0x0800u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0x5421u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    let count = entries.len() as u16;
    out.extend_from_slice(&central);

    // End of central directory record
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn safe_stem(title: &str, fallback: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect();
    let compact = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = compact.chars().take(72).collect();
    if clipped.is_empty() {
        fallback.to_owned()
    } else {
        clipped
    }
}

pub async fn export(
    State(app): State<App>,
    Path(pid): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response> {
    let mode = match q.get("mode").map(String::as_str) {
        Some("bilingual") => "bilingual",
        Some("original") => "original",
        _ => "translated",
    };
    let as_md = q.get("format").map(String::as_str) == Some("md");

    let (bytes, content_type, ascii_name, utf8_name) = blocking(move || {
        app.paper(&pid, true)?;
        let root = dir_for(&app, &pid);
        let doc_path = root.join("doc.json");
        if !doc_path.is_file() {
            return Err(missing());
        }
        let stored: Value =
            serde_json::from_slice(&fs::read(&doc_path)?).map_err(|_| bad("翻译缓存已损坏"))?;
        let doc = &stored["doc"];
        let title = doc["title"].as_str().unwrap_or(&pid);
        let suffix = match mode {
            "bilingual" => "bilingual",
            "original" => "original",
            _ => "translated",
        };
        let stem = safe_stem(title, &pid);
        let md = serialize_markdown(doc, mode, "images/");

        if as_md {
            let ascii = format!("folio-{pid}-{suffix}.md");
            let utf8 = format!("{stem}-{suffix}.md");
            return Ok((md.into_bytes(), "text/markdown; charset=utf-8", ascii, utf8));
        }

        let mut entries: Vec<(String, Vec<u8>)> = vec![(format!("{stem}.md"), md.into_bytes())];
        let mut seen = std::collections::HashSet::new();
        let assets_dir = root.join("assets");
        if let Some(blocks) = doc["blocks"].as_array() {
            for block in blocks {
                if block["kind"].as_str() == Some("formula")
                    && block["formulaLatex"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                {
                    continue;
                }
                if let Some(asset) = block["image"]["asset"]
                    .as_str()
                    .filter(|s| is_safe_asset(s))
                    && seen.insert(asset.to_owned())
                {
                    let file = assets_dir.join(asset);
                    if file.is_file() && !file.is_symlink() {
                        entries.push((format!("images/{asset}"), fs::read(file)?));
                    }
                }
            }
        }
        let zip = build_zip(&entries);
        let ascii = format!("folio-{pid}-{suffix}.zip");
        let utf8 = format!("{stem}-{suffix}.zip");
        Ok((zip, "application/zip", ascii, utf8))
    })
    .await?;

    let encoded: String = utf8_name
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.') {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    let disposition = format!("attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{encoded}");

    Ok((
        [
            (header::CONTENT_TYPE, content_type.to_owned()),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, "private, no-store".to_owned()),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_name_validation_rejects_traversal() {
        assert!(is_safe_asset("p1-fig-1.png"));
        assert!(is_safe_asset("p12_tbl_2.png"));
        assert!(!is_safe_asset("../secret.png"));
        assert!(!is_safe_asset("p1-fig-1.jpg"));
        assert!(!is_safe_asset(".png"));
    }

    #[test]
    fn zip_builder_emits_valid_archive_headers() {
        let entries = vec![
            ("paper.md".to_owned(), b"# Hello\n".to_vec()),
            (
                "images/p1-fig-1.png".to_owned(),
                b"\x89PNG\r\n\x1a\n1234".to_vec(),
            ),
        ];
        let zip = build_zip(&entries);
        assert_eq!(&zip[..4], b"PK\x03\x04");
        assert_eq!(&zip[zip.len() - 22..zip.len() - 18], b"PK\x05\x06");
        let count = u16::from_le_bytes([zip[zip.len() - 12], zip[zip.len() - 11]]);
        assert_eq!(count, 2);
    }

    #[test]
    fn markdown_serializer_handles_bilingual_figures_captions_and_footnotes() {
        let doc = json!({
            "title": "Sample Paper",
            "blocks": [
                { "kind": "title", "page": 1, "text": "Wi-Fi Grounding", "translation": "Wi-Fi 定位" },
                { "kind": "figure", "page": 1, "text": "Fig. 1. Overview", "image": { "asset": "p1-fig-1.png" } },
                { "kind": "caption", "page": 1, "text": "Fig. 1. Overview.", "translation": "图 1. 概览。" },
                { "kind": "paragraph", "page": 1, "text": "Robots navigate.", "translation": "机器人进行导航。" },
                { "kind": "footnote", "page": 1, "text": "Manuscript received Jan 1, 2023.", "omitted": true, "skipTranslate": true },
                { "kind": "footnote", "page": 1, "text": "1 Equal contribution.", "translation": "1 同等贡献。" }
            ]
        });
        let md = serialize_markdown(&doc, "bilingual", "images/");
        assert!(md.contains("# Wi-Fi Grounding\n\n# Wi-Fi 定位"));
        assert!(md.contains("![Fig. 1. Overview](images/p1-fig-1.png)"));
        assert!(md.contains("*Fig. 1. Overview.*\n\n*图 1. 概览。*"));
        assert!(md.contains("Robots navigate.\n\n机器人进行导航。"));
        assert!(!md.contains("Manuscript received"));
        assert!(md.contains("> **Footnote (p.1):** 1 Equal contribution."));
    }
}
