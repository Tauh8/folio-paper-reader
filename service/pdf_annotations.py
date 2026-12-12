"""Read and write native PDF annotations, including the metadata of older Folio versions."""

import json
from io import BytesIO
from math import dist
from pathlib import Path
from threading import Lock

from pypdf import PdfReader
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    FloatObject,
    NameObject,
    NumberObject,
    TextStringObject,
)
from reportlab.lib.textsplit import wordSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from mark_models import MarginNote, Mark, Segment
from pdf_geometry import PageSpace

LABEL_FONT = "Folio-NotoSansSC"
FONT_FILE = Path(__file__).resolve().parents[1] / "vendor/fonts/NotoSansSC-Regular.ttf"
# ReportLab's TrueType subset state is document-specific and cannot be shared concurrently.
_label_font_lock = Lock()
K = NameObject


def numbers(values):
    return ArrayObject(FloatObject(float(v)) for v in values)


def existing_marks(doc):
    found = {}
    companions = []
    for page_index, page in enumerate(doc.pages):
        for ref in page.annotations or ():
            annot = ref.get_object()
            if isinstance(annot, dict) and "/FolioMarginOf" in annot:
                companions.append((str(annot["/FolioMarginOf"]), page_index, ref))
                continue
            raw = annot.get("/Qingjing") if isinstance(annot, dict) else None
            if not isinstance(raw, str):
                continue
            try:
                meta = json.loads(raw)
                segment = Segment.model_validate(meta["segment"])
                Mark.model_validate({**meta, "segments": [segment]})
            except (ValueError, KeyError, TypeError):
                continue
            if meta.get("margin") is not None:
                try:
                    meta["margin"] = MarginNote.model_validate(
                        meta["margin"]
                    ).model_dump(mode="json")
                except ValueError:
                    meta.pop("margin")
            record = found.setdefault(meta["id"], {**meta, "segments": [], "refs": []})
            record["segments"].append(meta["segment"])
            record["refs"].append((page_index, ref))
    for key, page_index, ref in companions:
        if key in found:
            found[key]["refs"].append((page_index, ref))
    return found


def appearance(writer, box, draw):
    """A self-contained form XObject lets external readers display the same mark."""
    left, b, r, t = box
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(r - left, t - b), invariant=True)
    canvas.translate(-left, -b)
    draw(canvas)
    canvas.showPage()
    canvas.save()
    page = PdfReader(buffer).pages[0]
    form = DecodedStreamObject()
    form.set_data(page.get_contents().get_data())
    form.update(
        {
            K("/Type"): K("/XObject"),
            K("/Subtype"): K("/Form"),
            K("/BBox"): numbers([0, 0, r - left, t - b]),
            K("/Resources"): page["/Resources"].clone(writer, force_duplicate=True),
        }
    )
    return DictionaryObject({K("/N"): writer._add_object(form)})


def ensure_font():
    if LABEL_FONT not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(LABEL_FONT, str(FONT_FILE), asciiReadable=False))


def note_lines(text, width, size):
    with _label_font_lock:
        ensure_font()
        return [line for _, line in wordSplit(text, width, LABEL_FONT, size)]


def font_appearance(writer, box, draw):
    with _label_font_lock:
        ensure_font()
        return appearance(writer, box, draw)


def add_margin(writer, mark, segment, margin, space):
    left, t, r, b = margin["rect"]
    corners = [space.point(x, y) for x in (left, r) for y in (t, b)]
    xs, ys = zip(*corners)
    box = (min(xs), min(ys), max(xs), max(ys))
    font = margin["font"] * dist(space.point(0, 0), space.point(1, 0))

    def draw(c):
        c.translate(*space.point(left, t))
        c.rotate(space.rotation)
        c.setFillColorRGB(0.18, 0.32, 0.27)
        c.setFont(LABEL_FONT, font)
        for i, line in enumerate(margin["lines"]):
            c.drawString(0, -(i * 1.32 + 1) * font, line)

    writer.add_annotation(
        segment.page - 1,
        DictionaryObject(
            {
                K("/Type"): K("/Annot"),
                K("/Subtype"): K("/FreeText"),
                K("/Rect"): numbers(box),
                K("/F"): NumberObject(4),
                K("/Contents"): TextStringObject(mark.text),
                K("/T"): TextStringObject("Folio"),
                K("/NM"): TextStringObject(f"folio-margin-{mark.id}"),
                K("/FolioMarginOf"): TextStringObject(str(mark.id)),
                K("/DA"): TextStringObject(f"0.18 0.32 0.27 rg /Helv {font:.2f} Tf"),
                K("/AP"): font_appearance(writer, box, draw),
            }
        ),
    )


def add_segment(writer, mark, segment, index, revision, margin=None):
    page = writer.pages[segment.page - 1]
    space = PageSpace.for_page(page)
    quads = [
        [
            space.point(left, t),
            space.point(r, t),
            space.point(left, b),
            space.point(r, b),
        ]
        for left, t, r, b in segment.rects
    ]
    points = [space.point(*pt) for pt in segment.points]
    vertices = points if mark.kind == "ink" else [pt for quad in quads for pt in quad]
    xs, ys = zip(*vertices)
    pad = mark.width / 2 + 0.5 if mark.kind == "ink" else 0
    box = (min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad)
    rgb = [int(mark.color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    subtype, subject = {
        "label": ("FreeText", "标签"),
        "highlight": ("Highlight", "选段批注"),
        "underline": ("Underline", "下划线"),
        "strike": ("StrikeOut", "删除线"),
        "ink": ("Ink", "手写"),
    }[mark.kind]
    meta = {
        **mark.model_dump(mode="json", exclude={"segments"}),
        "revision": revision,
        "margin": margin,
        "segment": segment.model_dump(),
    }
    annotation = DictionaryObject(
        {
            K("/Type"): K("/Annot"),
            K("/Subtype"): K("/" + subtype),
            K("/Rect"): numbers(box),
            K("/F"): NumberObject(4),
            K("/C"): numbers(rgb),
            K("/Contents"): TextStringObject(mark.text),
            K("/T"): TextStringObject("Folio"),
            K("/Subj"): TextStringObject(subject),
            K("/NM"): TextStringObject(f"qingjing-{mark.id}-{index}"),
            K("/Qingjing"): TextStringObject(
                json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
            ),
        }
    )

    def draw(c):
        c.setFillColorRGB(*rgb)
        if mark.kind == "highlight":
            c.setFillAlpha(0.38)
            c.setBlendMode("Multiply")
            path = c.beginPath()
            for tl, tr, bl, br in quads:
                path.moveTo(*tl)
                for pt in (tr, br, bl):
                    path.lineTo(*pt)
                path.close()
            c.drawPath(path, fill=1, stroke=0, fillMode=1)
        elif mark.kind in ("underline", "strike"):
            c.setStrokeColorRGB(*rgb)
            c.setLineWidth(0.9)
            for left, t, r, b in segment.rects:
                y = t + (b - t) * (0.52 if mark.kind == "strike" else 0.94)
                c.line(*space.point(left, y), *space.point(r, y))
        elif mark.kind == "ink":
            c.setStrokeColorRGB(*rgb)
            c.setLineWidth(mark.width)
            c.setLineCap(1)
            c.setLineJoin(1)
            path = c.beginPath()
            path.moveTo(*points[0])
            for pt in points[1:]:
                path.lineTo(*pt)
            c.drawPath(path)
        else:
            tl, tr, bl, _ = quads[0]
            width, height = dist(tl, tr), dist(tl, bl)
            c.translate(*bl)
            c.rotate(space.rotation)
            c.rect(0, 0, width, height, stroke=0, fill=1)
            c.setFillColorRGB(0.1, 0.13, 0.12)
            size = min(
                9,
                max(1, height * 0.7),
                max(
                    1,
                    (width - 4)
                    / max(0.01, pdfmetrics.stringWidth(mark.text, LABEL_FONT, 1)),
                ),
            )
            c.setFont(LABEL_FONT, size)
            c.drawString(2, max(0, (height - size) * 0.5) + size * 0.12, mark.text)

    if mark.kind in ("highlight", "underline", "strike"):
        annotation[K("/QuadPoints")] = numbers(
            v for quad in quads for pt in quad for v in pt
        )
    elif mark.kind == "ink":
        annotation[K("/InkList")] = ArrayObject(
            [numbers(v for pt in points for v in pt)]
        )
        annotation[K("/BS")] = DictionaryObject({K("/W"): FloatObject(mark.width)})
    else:
        annotation[K("/DA")] = TextStringObject("0.1 0.13 0.12 rg /Helv 9 Tf")
    if mark.kind == "label":
        annotation[K("/AP")] = font_appearance(writer, box, draw)
    else:
        annotation[K("/AP")] = appearance(writer, box, draw)
    writer.add_annotation(segment.page - 1, annotation)
    if index == 0 and margin:
        add_margin(writer, mark, segment, margin, space)
