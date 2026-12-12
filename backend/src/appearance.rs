//! Self-contained native PDF appearance streams. Glyph outlines let other
//! readers print Chinese notes without embedding a full font in every paper.
use super::*;
use lopdf::{Document, Object, Stream, dictionary, text_string};
use marks::{Mark, Placement, Segment};
use pdf::Space;
use std::fmt::Write as _;
use ttf_parser::{Face, OutlineBuilder};
type Rect = [f64; 4];

fn font() -> Face<'static> {
    Face::parse(
        include_bytes!("../../vendor/fonts/NotoSansSC-Regular.ttf"),
        0,
    )
    .expect("bundled Noto")
}
fn advance(face: &Face, c: char) -> f64 {
    face.glyph_index(c)
        .and_then(|g| face.glyph_hor_advance(g))
        .unwrap_or(face.units_per_em()) as f64
        / face.units_per_em() as f64
}
pub fn margin(path: &FilePath, mark: &Mark, others: &[Value]) -> Result<Value> {
    let text = mark.text.trim();
    let explicit = mark.placement == Some(Placement::Margin);
    if !matches!(mark.kind.as_str(), "highlight" | "underline" | "strike")
        || mark.placement == Some(Placement::Pin)
        || text.is_empty()
        || text.chars().count() > if explicit { 112 } else { 40 }
        || text.lines().count() > 1
    {
        return Ok(Value::Null);
    }
    let seg = &mark.segments[0];
    let page = seg.page;
    let anchor = seg.rects[0];
    let (space, mut boxes) = pdf::geometry(path, page, true)?;
    let (width, height) = space.size();
    for m in others {
        if m["margin"]["page"] == page
            && let Ok(rect) = serde_json::from_value::<Rect>(m["margin"]["rect"].clone())
        {
            boxes.push(rect)
        }
        if let Ok(parts) = serde_json::from_value::<Vec<Segment>>(m["segments"].clone()) {
            for s in parts.into_iter().filter(|s| s.page == page) {
                boxes.extend(s.rects);
                if !s.points.is_empty() {
                    boxes.push(bounds(&s.points, 0.))
                }
            }
        }
    }
    let face = font();
    let size = 7.5;
    let pad = 3. / width;
    for delta in [0., 10., -10., 22., -22., 36., -36.] {
        for pts in [56., 44., 33., 23.] {
            let w = (pts / width).min(0.13);
            if w * width < size + 2. {
                continue;
            }
            let mut lines = vec![String::new()];
            let mut line_width = 0.;
            for c in text.chars() {
                let step = advance(&face, c) * size;
                if line_width + step > w * width - 2. {
                    lines.push(String::new());
                    line_width = 0.
                }
                lines.last_mut().unwrap().push(c);
                line_width += step;
            }
            let h = lines.len() as f64 * size * 1.32 / height;
            if lines.len() > (if explicit { 16 } else { 6 }) || h + 6. / height > 1. {
                continue;
            }
            let x = if anchor[0] + anchor[2] <= 1. {
                pad
            } else {
                1. - pad - w
            };
            let y = (anchor[1] + delta / height).clamp(3. / height, 1. - h - 3. / height);
            if boxes.iter().any(|[l, t, r, b]| {
                x < r + pad && x + w > l - pad && y < b + 2. / height && y + h > t - 2. / height
            }) {
                continue;
            }
            return Ok(json!({"page":page,"rect":[x,y,x+w,y+h],"lines":lines,"font":size/width}));
        }
    }
    Ok(Value::Null)
}
struct Draw {
    cmd: String,
    last: (f32, f32),
}
impl OutlineBuilder for Draw {
    fn move_to(&mut self, x: f32, y: f32) {
        self.last = (x, y);
        let _ = writeln!(self.cmd, "{x} {y} m");
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.last = (x, y);
        let _ = writeln!(self.cmd, "{x} {y} l");
    }
    fn quad_to(&mut self, a: f32, b: f32, x: f32, y: f32) {
        let (x0, y0) = self.last;
        self.curve_to(
            (x0 + 2. * a) / 3.,
            (y0 + 2. * b) / 3.,
            (x + 2. * a) / 3.,
            (y + 2. * b) / 3.,
            x,
            y,
        )
    }
    fn curve_to(&mut self, a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) {
        self.last = (x, y);
        let _ = writeln!(self.cmd, "{a:.2} {b:.2} {c:.2} {d:.2} {x} {y} c");
    }
    fn close(&mut self) {
        self.cmd.push_str("h\n")
    }
}
fn glyphs(cmd: &mut String, face: &Face, text: &str, left: f64, y: f64, size: f64) {
    let scale = size / face.units_per_em() as f64;
    let mut x = left;
    for c in text.chars() {
        let mut draw = Draw {
            cmd: String::new(),
            last: (0., 0.),
        };
        if let Some(g) = face.glyph_index(c)
            && face.outline_glyph(g, &mut draw).is_some()
        {
            let _ = writeln!(
                cmd,
                "q {scale:.7} 0 0 {scale:.7} {x:.3} {y:.3} cm\n{}f Q",
                draw.cmd
            );
        }
        x += advance(face, c) * size;
    }
}
fn nums(values: impl IntoIterator<Item = f64>) -> Object {
    Object::Array(values.into_iter().map(|x| Object::Real(x as f32)).collect())
}
fn bounds(pts: &[[f64; 2]], pad: f64) -> Rect {
    pts.iter().fold(
        [f64::MAX, f64::MAX, f64::MIN, f64::MIN],
        |[l, b, r, t], &[x, y]| {
            [
                l.min(x - pad),
                b.min(y - pad),
                r.max(x + pad),
                t.max(y + pad),
            ]
        },
    )
}
pub fn add(
    doc: &mut Document,
    space: Space,
    mark: &Mark,
    index: usize,
    margin: &Value,
    side: bool,
) -> Result<Object> {
    let seg = &mark.segments[index];
    let kind = if side { "margin" } else { mark.kind.as_str() };
    let (subtype, subject) = match kind {
        "ink" => ("Ink", "手写"),
        "highlight" => ("Highlight", "选段批注"),
        "underline" => ("Underline", "下划线"),
        "strike" => ("StrikeOut", "删除线"),
        "margin" => ("FreeText", "页边笔记"),
        _ => ("FreeText", "标签"),
    };
    let rects = if side {
        vec![serde_json::from_value(margin["rect"].clone()).map_err(|_| bad("无效边注"))?]
    } else {
        seg.rects.clone()
    };
    let points: Vec<_> = if kind == "ink" {
        seg.points.iter().map(|&[x, y]| space.point(x, y)).collect()
    } else {
        rects
            .iter()
            .flat_map(|&[l, t, r, b]| {
                [
                    space.point(l, t),
                    space.point(r, t),
                    space.point(l, b),
                    space.point(r, b),
                ]
            })
            .collect()
    };
    let bbox = bounds(
        &points,
        if kind == "ink" {
            mark.width / 2. + 0.5
        } else {
            0.
        },
    );
    let rgb =
        [1, 3, 5].map(|i| u8::from_str_radix(&mark.color[i..i + 2], 16).unwrap() as f64 / 255.);
    let mut annotation = dictionary! {"Type"=>"Annot","Subtype"=>subtype,"F"=>4,"Rect"=>nums(bbox),"C"=>nums(rgb),
    "Contents"=>text_string(&mark.text),"T"=>text_string("Folio"),"Subj"=>text_string(subject)};
    if side {
        annotation.set("FolioMarginOf", text_string(&mark.id.to_string()));
        annotation.set("NM", text_string(&format!("folio-margin-{}", mark.id)));
    } else {
        let meta = json!({"id":mark.id,"kind":kind,"text":mark.text,"quote":mark.quote,
            "color":mark.color,"width":mark.width,"placement":mark.placement,
            "revision":mark.revision,"margin":margin,"segment":seg});
        annotation.set("Qingjing", text_string(&meta.to_string()));
        annotation.set("NM", text_string(&format!("qingjing-{}-{index}", mark.id)));
    }
    let mut resources = dictionary! {};
    let [a, b, c] = rgb;
    let mut cmd = format!("q {a:.5} {b:.5} {c:.5} rg\n");
    match kind {
        "highlight" => {
            annotation.set("QuadPoints", nums(points.iter().flatten().copied()));
            resources.set(
                "ExtGState",
                dictionary! {"HL"=>dictionary!{"ca"=>0.38,"BM"=>"Multiply"}},
            );
            cmd.push_str("/HL gs\n");
            for quad in points.chunks_exact(4) {
                for i in [0, 1, 3, 2] {
                    let [x, y] = quad[i];
                    let op = if i == 0 { "m" } else { "l" };
                    let _ = writeln!(cmd, "{x:.4} {y:.4} {op}");
                }
                cmd.push_str("h\n");
            }
            cmd.push_str("f\n")
        }
        "underline" | "strike" => {
            annotation.set("QuadPoints", nums(points.iter().flatten().copied()));
            let _ = writeln!(cmd, "{a:.5} {b:.5} {c:.5} RG 0.9 w");
            for [l, t, r, b] in &rects {
                let y = t + (b - t) * if kind == "strike" { 0.52 } else { 0.94 };
                let [x0, y0] = space.point(*l, y);
                let [x1, y1] = space.point(*r, y);
                let _ = writeln!(cmd, "{x0:.4} {y0:.4} m {x1:.4} {y1:.4} l S");
            }
        }
        "ink" => {
            annotation.set(
                "InkList",
                Object::Array(vec![nums(points.iter().flatten().copied())]),
            );
            annotation.set("BS", dictionary! {"W"=>mark.width});
            let _ = writeln!(cmd, "{a:.5} {b:.5} {c:.5} RG {} w 1 J 1 j", mark.width);
            for (i, [x, y]) in points.iter().enumerate() {
                let op = if i == 0 { "m" } else { "l" };
                let _ = writeln!(cmd, "{x:.4} {y:.4} {op}");
            }
            cmd.push_str("S\n")
        }
        _ => {
            annotation.set("DA", text_string("0.1 0.13 0.12 rg /Helv 9 Tf"));
            let face = font();
            let [l, t, r, b] = rects[0];
            let (pw, ph) = space.size();
            let (w, h) = ((r - l) * pw, (b - t) * ph);
            let [x, y] = space.point(l, b);
            let [right, ry] = space.point(r, b);
            let [tx, top] = space.point(l, t);
            let _ = writeln!(
                cmd,
                "{:.0} {:.0} {:.0} {:.0} {x:.4} {y:.4} cm",
                (right - x) / w,
                (ry - y) / w,
                (tx - x) / h,
                (top - y) / h
            );
            if side {
                cmd.push_str("0.18 0.32 0.27 rg\n");
                let size = margin["font"].as_f64().unwrap() * pw;
                for (i, line) in margin["lines"].as_array().unwrap().iter().enumerate() {
                    glyphs(
                        &mut cmd,
                        &face,
                        line.as_str().unwrap(),
                        0.,
                        h - (i as f64 * 1.32 + 1.) * size,
                        size,
                    )
                }
            } else {
                let _ = writeln!(cmd, "0 0 {w:.4} {h:.4} re f 0.1 0.13 0.12 rg");
                let width = mark.text.chars().map(|c| advance(&face, c)).sum::<f64>();
                let size = (h * 0.7).min((w - 4.) / width.max(0.01)).clamp(1., 9.);
                glyphs(
                    &mut cmd,
                    &face,
                    &mark.text,
                    2.,
                    (h - size) * 0.5 + size * 0.12,
                    size,
                )
            }
        }
    }
    cmd.push_str("Q\n");
    let mut form = Stream::new(
        dictionary! {"Type"=>"XObject","Subtype"=>"Form","BBox"=>nums(bbox),"Resources"=>resources},
        cmd.into_bytes(),
    );
    form.compress()?;
    annotation.set("AP", dictionary! {"N"=>doc.add_object(form)});
    Ok(Object::Reference(doc.add_object(annotation)))
}
