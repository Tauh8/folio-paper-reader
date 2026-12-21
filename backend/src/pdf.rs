//! All PDFium handles are scoped to a blocking task and closed under the same lock.
use super::*;
use pdfium_render::prelude::{
    FPDF_DOCUMENT, FPDF_FILEACCESS, FPDF_PAGE, FPDF_TEXTPAGE, FS_RECTF, Pdfium,
    PdfiumLibraryBindings,
};
use std::{
    ffi::{c_int, c_uchar, c_ulong, c_void},
    io::{Read, Seek, SeekFrom},
    sync::OnceLock,
};
use tokio::io::AsyncWriteExt;
use unicode_normalization::UnicodeNormalization;

static PDFIUM: OnceLock<Pdfium> = OnceLock::new();
static NATIVE: Mutex<()> = Mutex::new(());
pub fn init(path: PathBuf) -> Result<()> {
    let bindings = Pdfium::bind_to_library(&path)
        .map_err(|e| err(500, format!("无法加载 PDFium {} ({e:?})", path.display())))?;
    PDFIUM
        .set(Pdfium::new(bindings))
        .map_err(|_| err(500, "PDFium 重复初始化"))
}
fn api() -> &'static dyn PdfiumLibraryBindings {
    PDFIUM.get().expect("PDFium").bindings()
}
struct Doc {
    raw: FPDF_DOCUMENT,
    _file: Box<std::fs::File>,
}
struct Page(FPDF_PAGE);
struct Text(FPDF_TEXTPAGE);
impl Drop for Doc {
    fn drop(&mut self) {
        api().FPDF_CloseDocument(self.raw)
    }
}
impl Drop for Page {
    fn drop(&mut self) {
        api().FPDF_ClosePage(self.0)
    }
}
impl Drop for Text {
    fn drop(&mut self) {
        api().FPDFText_ClosePage(self.0)
    }
}
unsafe extern "C" fn read_block(
    param: *mut c_void,
    position: c_ulong,
    buf: *mut c_uchar,
    size: c_ulong,
) -> c_int {
    if param.is_null() || buf.is_null() {
        return 0;
    }
    let file = unsafe { &mut *(param as *mut std::fs::File) };
    let slice = unsafe { std::slice::from_raw_parts_mut(buf, size as usize) };
    #[allow(clippy::unnecessary_cast)]
    let pos = position as u64;
    if file.seek(SeekFrom::Start(pos)).is_err() {
        return 0;
    }
    i32::from(file.read_exact(slice).is_ok())
}
fn open<T>(path: &FilePath, read: impl FnOnce(&Doc) -> Result<T>) -> Result<T> {
    let _guard = NATIVE.lock().unwrap_or_else(|e| e.into_inner());
    let file = std::fs::File::open(path).map_err(|_| bad("请使用可读取且已解锁的 PDF"))?;
    let len = file
        .metadata()
        .map_err(|_| bad("请使用可读取且已解锁的 PDF"))?
        .len();
    let len = c_ulong::try_from(len).map_err(|_| bad("PDF 体积超出限制"))?;
    let mut boxed = Box::new(file);
    let mut access = FPDF_FILEACCESS {
        m_FileLen: len,
        m_GetBlock: Some(read_block),
        m_Param: (&mut *boxed as *mut std::fs::File).cast(),
    };
    let raw = api().FPDF_LoadCustomDocument(&mut access, None);
    if raw.is_null() {
        return Err(bad("请使用可读取且已解锁的 PDF"));
    }
    let doc = Doc { raw, _file: boxed };
    if doc.len() == 0 || api().FPDF_GetSecurityHandlerRevision(raw) >= 0 {
        return Err(bad("PDF 没有页面或尚未解锁"));
    }
    read(&doc)
}
impl Doc {
    fn len(&self) -> u32 {
        api().FPDF_GetPageCount(self.raw).max(0) as u32
    }
    fn page(&self, n: u32) -> Result<Page> {
        if n == 0 || n > self.len() {
            return Err(bad("页码超出范围"));
        }
        let raw = api().FPDF_LoadPage(self.raw, (n - 1) as i32);
        if raw.is_null() {
            return Err(bad("无法打开此页"));
        }
        Ok(Page(raw))
    }
    fn meta(&self, key: &str) -> String {
        let mut buf = [0u16; 2048];
        let n = api().FPDF_GetMetaText(self.raw, key, buf.as_mut_ptr().cast(), 4096) as usize;
        if !(2..=4096).contains(&n) {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..n / 2 - 1])
            .trim()
            .to_owned()
    }
}
pub fn inspect(path: &FilePath) -> Result<(u32, String, String)> {
    open(path, |d| Ok((d.len(), d.meta("Title"), d.meta("Author"))))
}
#[derive(Clone, Copy, Debug)]
pub struct Space {
    left: f64,
    bottom: f64,
    w: f64,
    h: f64,
    rotation: i32,
}
impl Space {
    pub fn size(self) -> (f64, f64) {
        if self.rotation % 2 == 0 {
            (self.w, self.h)
        } else {
            (self.h, self.w)
        }
    }
    pub fn point(self, x: f64, y: f64) -> [f64; 2] {
        let (u, v) = match self.rotation {
            1 => (y, x),
            2 => (1. - x, y),
            3 => (1. - y, 1. - x),
            _ => (x, 1. - y),
        };
        [self.left + u * self.w, self.bottom + v * self.h]
    }
    fn normal(self, x: f64, y: f64) -> (f64, f64) {
        let (u, v) = ((x - self.left) / self.w, (y - self.bottom) / self.h);
        match self.rotation {
            1 => (v, u),
            2 => (1. - u, v),
            3 => (1. - v, 1. - u),
            _ => (u, 1. - v),
        }
    }
    fn rect(self, l: f64, b: f64, r: f64, t: f64) -> [f64; 4] {
        let (x, y) = self.normal(l, b);
        let (u, v) = self.normal(r, t);
        [
            x.min(u).max(0.),
            y.min(v).max(0.),
            x.max(u).min(1.),
            y.max(v).min(1.),
        ]
    }
}
impl Page {
    fn space(&self) -> Result<Space> {
        let mut r = FS_RECTF {
            left: 0.,
            bottom: 0.,
            right: 0.,
            top: 0.,
        };
        if api().FPDF_GetPageBoundingBox(self.0, &mut r) == 0
            || r.right <= r.left
            || r.top <= r.bottom
        {
            return Err(bad("无效页面尺寸"));
        }
        Ok(Space {
            left: r.left.into(),
            bottom: r.bottom.into(),
            w: (r.right - r.left).into(),
            h: (r.top - r.bottom).into(),
            rotation: api().FPDFPage_GetRotation(self.0),
        })
    }
    fn text(&self) -> Result<Text> {
        let raw = api().FPDFText_LoadPage(self.0);
        if raw.is_null() {
            return Err(bad("页面文字不可用"));
        }
        Ok(Text(raw))
    }
}
impl Text {
    fn chars(&self) -> impl Iterator<Item = (i32, char)> + '_ {
        let api = api();
        (0..api.FPDFText_CountChars(self.0).min(500000))
            .filter_map(move |i| char::from_u32(api.FPDFText_GetUnicode(self.0, i)).map(|c| (i, c)))
    }
    fn plain(&self, max: usize) -> String {
        self.chars().take(max).map(|(_, c)| c).collect()
    }
}
pub fn read_page(path: &FilePath, n: u32) -> Result<Value> {
    open(path, |doc| {
        Ok(json!({"page":n,"total":doc.len(),"text":doc.page(n)?.text()?.plain(16000)}))
    })
}
pub fn sample(path: &FilePath) -> Result<String> {
    open(path, |d| {
        let mut out = String::new();
        for n in 1..=d.len().min(3) {
            out.push_str(&d.page(n)?.text()?.plain(3500))
        }
        if d.len() > 3 {
            out.push_str(&d.page(d.len())?.text()?.plain(1800))
        }
        Ok(out)
    })
}
pub fn front_matter(path: &FilePath) -> Result<Value> {
    open(path, |d| {
        let mut text = d.page(1)?.text()?.plain(2800);
        if d.len() >= 2 {
            let p2 = d.page(2)?.text()?.plain(1000);
            if !p2.trim().is_empty() {
                text.push_str("\n--- Page 2 ---\n");
                text.push_str(&p2);
            }
        }
        Ok(json!({
            "pages": d.len(),
            "pdfTitle": clip(&d.meta("Title"), 240),
            "pdfAuthor": clip(&d.meta("Author"), 240),
            "excerpt": text.split_whitespace().collect::<Vec<_>>().join(" ")
        }))
    })
}
pub fn search(path: &FilePath, query: &str, cancel: &CancellationToken) -> Result<Value> {
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.len() > 2048 {
        return Err(bad("检索词为空或过长"));
    }
    open(path, |doc| {
        let mut hits = vec![];
        for page in 1..=doc.len() {
            if cancel.is_cancelled() {
                break;
            }
            let text = doc
                .page(page)?
                .text()?
                .plain(500000)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let lower = text.to_lowercase();
            if let Some(pos) = lower.find(&query) {
                let start = lower[..pos].chars().count().saturating_sub(260);
                let excerpt: String = text.chars().skip(start).take(740).collect();
                hits.push(json!({"page":page,"excerpt":excerpt}));
                if hits.len() == 14 {
                    break;
                }
            }
        }
        Ok(json!(hits))
    })
}
pub fn fold(s: &str) -> String {
    s.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| !c.is_whitespace() && !matches!(c, '-' | '\u{ad}' | '\x02'))
        .collect()
}
pub fn text_batch(path: &FilePath, first: u32) -> Result<(u32, Vec<String>)> {
    open(path, |doc| {
        let mut pages = Vec::new();
        for n in first..=doc.len().min(first.saturating_add(11)) {
            let page = doc.page(n)?;
            let raw = page.text()?.plain(500000);
            pages.push(raw.split_whitespace().collect::<Vec<_>>().join(" "));
        }
        Ok((doc.len(), pages))
    })
}
pub fn locate(path: &FilePath, page: u32, quote: &str) -> Result<Vec<[f64; 4]>> {
    matched(path, page, quote, true)
}
// Some subset fonts have usable advances but no ink bounds. PDFium
// returns a successful all-zero run rectangle for these fonts. Use its
// character cells only for that occurrence, never guess another location.
fn push_cell(cells: &mut Vec<[f64; 4]>, rect: [f64; 4]) {
    let [x, y, r, b] = rect;
    if x >= r || y >= b || !rect.iter().all(|v| v.is_finite()) {
        return;
    }
    if let Some(prev) = cells.last_mut() {
        let h = (prev[3] - prev[1]).min(b - y);
        let overlap = prev[3].min(b) - prev[1].max(y);
        let gap = x.max(prev[0]) - r.min(prev[2]);
        if overlap >= h * 0.65 && gap <= h * 0.65 {
            *prev = [
                prev[0].min(x),
                prev[1].min(y),
                prev[2].max(r),
                prev[3].max(b),
            ];
            return;
        }
    }
    cells.push(rect);
}
fn cells(text: &Text, space: Space, first: i32, last: i32) -> Vec<[f64; 4]> {
    let mut result = vec![];
    for index in first..=last {
        let mut cell = FS_RECTF {
            left: 0.,
            right: 0.,
            bottom: 0.,
            top: 0.,
        };
        if api().FPDFText_GetLooseCharBox(text.0, index, &mut cell) != 0 {
            push_cell(
                &mut result,
                space.rect(
                    cell.left.into(),
                    cell.bottom.into(),
                    cell.right.into(),
                    cell.top.into(),
                ),
            );
        }
    }
    result
}
pub fn matched(path: &FilePath, page: u32, quote: &str, unique: bool) -> Result<Vec<[f64; 4]>> {
    let needle = fold(quote);
    if needle.is_empty() || quote.chars().count() > 18000 {
        return Err(bad("引文无效"));
    }
    open(path, |d| {
        let pg = d.page(page)?;
        let space = pg.space()?;
        let text = pg.text()?;
        let mut hay = String::new();
        let mut offsets = vec![];
        for (i, c) in text.chars() {
            let item = fold(&c.to_string());
            hay.push_str(&item);
            offsets.resize(hay.len(), i);
        }
        let fail = || bad("引文无法唯一定位，请提供可辨认的原句");
        if unique && hay.find(&needle) != hay.rfind(&needle) {
            return Err(fail());
        }
        let mut rects = vec![];
        for (pos, _) in hay.match_indices(&needle).take(500) {
            let (first, last) = (offsets[pos], offsets[pos + needle.len() - 1]);
            let prior = rects.len();
            for i in 0..api().FPDFText_CountRects(text.0, first, last - first + 1) {
                let (mut l, mut b, mut r, mut t) = (0., 0., 0., 0.);
                if api().FPDFText_GetRect(text.0, i, &mut l, &mut t, &mut r, &mut b) != 0 {
                    let rect = space.rect(l, b, r, t);
                    if rect[0] < rect[2] && rect[1] < rect[3] {
                        rects.push(rect)
                    }
                }
            }
            if prior == rects.len() {
                rects.extend(cells(&text, space, first, last))
            }
        }
        if rects.is_empty() {
            return Err(fail());
        }
        Ok(rects)
    })
}
pub fn geometry(path: &FilePath, n: u32, occupied: bool) -> Result<(Space, Vec<[f64; 4]>)> {
    open(path, |d| {
        let page = d.page(n)?;
        let space = page.space()?;
        let mut boxes = vec![];
        if occupied {
            for i in 0..api().FPDFPage_CountObjects(page.0) {
                let obj = api().FPDFPage_GetObject(page.0, i);
                let (mut l, mut b, mut r, mut t) = (0., 0., 0., 0.);
                if !obj.is_null()
                    && api().FPDFPageObj_GetBounds(obj, &mut l, &mut b, &mut r, &mut t) != 0
                {
                    boxes.push(space.rect(l.into(), b.into(), r.into(), t.into()))
                }
            }
        }
        Ok((space, boxes))
    })
}
fn render(path: &FilePath, n: u32) -> Result<(Vec<u8>, i32, i32)> {
    open(path, |d| {
        let page = d.page(n)?;
        let (w, h) = page.space()?.size();
        let scale = (2600. / w.max(h)).min(3.);
        let (w, h) = ((w * scale).ceil() as i32, (h * scale).ceil() as i32);
        let bitmap = api().FPDFBitmap_Create(w, h, 0);
        if bitmap.is_null() {
            return Err(bad("无法渲染页面"));
        }
        api().FPDFBitmap_FillRect(bitmap, 0, 0, w, h, 0xffffffff);
        api().FPDF_RenderPageBitmap(bitmap, page.0, 0, 0, w, h, 0, 0);
        let mut out = format!("P6\n{w} {h}\n255\n").into_bytes();
        for px in api().FPDFBitmap_GetBuffer_as_slice(bitmap).chunks_exact(4) {
            out.extend_from_slice(&[px[2], px[1], px[0]])
        }
        api().FPDFBitmap_Destroy(bitmap);
        Ok((out, w, h))
    })
}
fn lines(tsv: &str, width: f64, height: f64) -> Value {
    let mut groups: Vec<(String, String, [f64; 4])> = vec![];
    for row in tsv.lines() {
        let f: Vec<_> = row.splitn(12, '\t').collect();
        if f.len() != 12 || f[0] != "5" || f[11].trim().is_empty() {
            continue;
        }
        let [x, y, w, h] = [6, 7, 8, 9].map(|i| f[i].parse().unwrap_or(-1.));
        if w <= 0. || h <= 0. || x < 0. || y < 0. || x + w > width || y + h > height {
            continue;
        }
        let key = f[2..5].join("/");
        if let Some((k, s, r)) = groups.last_mut()
            && k == &key
            && x - r[2] < (2. * h).max(width * 0.012)
        {
            s.push(' ');
            s.push_str(f[11].trim());
            *r = [r[0].min(x), r[1].min(y), r[2].max(x + w), r[3].max(y + h)];
        } else {
            groups.push((key, f[11].trim().to_owned(), [x, y, x + w, y + h]))
        }
    }
    Value::Array(
        groups
            .into_iter()
            .map(|(_, s, [l, t, r, b])| json!([s, l / width, t / height, r / width, b / height]))
            .collect(),
    )
}
pub async fn ocr(
    State(app): State<App>,
    Path((pid, page)): Path<(String, u32)>,
) -> Result<Json<Value>> {
    let path = app.paper(&pid, true)?;
    let _slot = app.ocr.acquire().await.unwrap();
    let mut cmd = tokio::process::Command::new("tesseract");
    use std::process::Stdio;
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.args(["stdin", "stdout", "tsv"])
        .env("OMP_THREAD_LIMIT", "1")
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let Ok(mut child) = cmd.spawn() else {
        return Ok(Json(json!([])));
    };
    let (ppm, w, h) = blocking(move || render(&path, page)).await?;
    let work = async move {
        child.stdin.take().unwrap().write_all(&ppm).await?;
        child.wait_with_output().await
    };
    if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(25), work).await
        && out.status.success()
    {
        return Ok(Json(lines(
            &String::from_utf8_lossy(&out.stdout),
            w.into(),
            h.into(),
        )));
    }
    Ok(Json(json!([])))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visual_coordinates_round_trip_through_every_rotation() {
        for rotation in 0..4 {
            let space = Space {
                left: -8.,
                bottom: 23.,
                w: 612.,
                h: 792.,
                rotation,
            };
            for (x, y) in [(0., 0.), (0.27, 0.94), (1., 1.)] {
                let [a, b] = space.point(x, y);
                let (u, v) = space.normal(a, b);
                assert!((u - x).abs() < 1e-9 && (v - y).abs() < 1e-9);
            }
        }
    }
    #[test]
    fn fallback_cells_separate_columns_and_baselines() {
        let mut rows = vec![];
        for cell in [
            [0., 0., 0., 0.],
            [0.1, 0.1, 0.14, 0.12],
            [0.145, 0.1, 0.16, 0.12],
            [0.49, 0.1, 0.53, 0.12],
            [0.49, 0.125, 0.525, 0.145],
        ] {
            push_cell(&mut rows, cell);
        }
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0], [0.1, 0.1, 0.16, 0.12]);
    }
    #[test]
    fn quote_matching_joins_discretionary_breaks_and_ligatures() {
        assert_eq!(fold("diﬀer-\nent"), "different");
        assert_eq!(fold("Cooper\x02\r\native"), "cooperative");
    }
    #[test]
    fn ocr_never_joins_distinct_columns_or_invalid_boxes() {
        let tsv = "5\t1\t2\t3\t4\t1\t1\t1\t8\t5\t90\tleft\n5\t1\t2\t3\t4\t2\t10\t1\t5\t5\t90\tword\n5\t1\t2\t3\t4\t3\t60\t1\t10\t5\t90\tright\n5\t1\t2\t3\t4\t4\t98\t1\t8\t5\t90\tinvalid";
        let items = lines(tsv, 100., 100.);
        assert_eq!(
            items,
            json!([
                ["left word", 0.01, 0.01, 0.15, 0.06],
                ["right", 0.60, 0.01, 0.70, 0.06]
            ])
        );
    }
}
