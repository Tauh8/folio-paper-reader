"""Round trip native annotations using disposable PDFs."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Text
from pypdf.generic import NameObject, TextStringObject

from pdf_test_helpers import sample_pdf


class AnnotationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.store = self.root / "library"
        self.store.mkdir()
        self.state = self.root / "state"
        self.state.mkdir()
        with patch.dict(
            os.environ, READER_LIBRARY=str(self.store), READER_STATE=str(self.state)
        ):
            import library
        self.lib = library
        self.uploads = self.store / "uploads"
        self.uploads.mkdir(exist_ok=True)
        for name, value in [
            ("LIB", self.store),
            ("STATE", self.state),
            ("UPLOADS", self.uploads),
        ]:
            m = patch.object(library, name, value)
            m.start()
            self.addCleanup(m.stop)
        self.path = self.uploads / "example.pdf"
        self.path.write_bytes(sample_pdf("Figure 1. Sample", rotation=90))
        self.original = self.path.read_bytes()

    def mark(self, kind):
        segment = (
            {"page": 1, "points": [[0.1, 0.1], [0.2, 0.2], [0.3, 0.15]]}
            if kind == "ink"
            else {"page": 1, "rects": [[0.2, 0.25, 0.5, 0.32]]}
        )
        return self.lib.Mark(id=uuid4(), kind=kind, text="中文笔记", segments=[segment])

    def test_atomic_gesture_on_rotated_page(self):
        changes = []
        for kind in ("underline", "strike", "ink"):
            mark = self.mark(kind)
            mark.text = ""
            mark.width = 5
            changes.append(self.lib.Change(id=mark.id, mark=mark, revision=0))
        self.lib.write_marks("example", changes)
        saved = self.path.read_bytes()
        annotations = {
            a.get_object()["/Subtype"]: a.get_object()
            for a in PdfReader(self.path).pages[0].annotations
        }
        for subtype in ("/Underline", "/StrikeOut"):
            self.assertEqual(len(annotations[subtype]["/QuadPoints"]), 8)
        self.assertEqual(annotations["/Ink"]["/BS"]["/W"], 5)
        deletions = [self.lib.Change(id=c.id, revision=1, mark=None) for c in changes]
        deletions[-1].revision = 0
        with self.assertRaises(self.lib.Problem):
            self.lib.write_marks("example", deletions)
        self.assertEqual(self.path.read_bytes(), saved)
        deletions[-1].revision = 1
        self.lib.write_marks("example", deletions)
        self.assertEqual(self.lib.list_marks("example"), [])

    def test_pdf_annotations_and_retry(self):
        for kind in ("label", "highlight", "ink"):
            mark = self.mark(kind)
            key = str(mark.id)
            saved = self.lib.write_mark("example", mark, key, 0)
            self.assertEqual(self.lib.write_mark("example", mark, key, 0), saved)
            with self.assertRaises(self.lib.Problem):
                self.lib.write_mark(
                    "example", mark.model_copy(update={"text": "另一条批注"}), key, 0
                )
        annotations = [
            ref.get_object() for ref in PdfReader(self.path).pages[0].annotations
        ]
        self.assertEqual(
            {a["/Subtype"] for a in annotations}, {"/FreeText", "/Highlight", "/Ink"}
        )
        self.assertTrue(
            all(
                a["/Contents"] == "中文笔记" and a["/T"] == "Folio" for a in annotations
            )
        )
        self.assertEqual(len(annotations), 4)
        self.assertEqual(len([a for a in annotations if "/FolioMarginOf" in a]), 1)
        self.assertEqual(len(self.lib.list_marks("example")), 3)
        self.assertTrue(all(a["/AP"]["/N"].get_data() for a in annotations))
        label = next(a for a in annotations if a["/Subtype"] == "/FreeText")
        fonts = label["/AP"]["/N"]["/Resources"]["/Font"].values()
        self.assertTrue(
            any(
                "/FontFile2" in font.get_object()["/FontDescriptor"]
                for font in fonts
                if "/FontDescriptor" in font.get_object()
            )
        )
        self.assertTrue(self.path.read_bytes().startswith(self.original))
        self.assertEqual(
            (self.state / "originals/example.pdf").read_bytes(), self.original
        )

    def test_concurrent_tool_retries_keep_the_first_note(self):
        from concurrent.futures import ThreadPoolExecutor

        mark = self.mark("highlight")

        def add(text):
            return self.lib.write_mark(
                "example",
                mark.model_copy(update={"text": text}),
                str(mark.id),
                0,
                create_once=True,
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            a, b = pool.map(add, ["第一次请求", "模型重试时改写了文字"])
        self.assertEqual(a, b)
        self.assertEqual(len(self.lib.list_marks("example")), 1)
        self.assertEqual(add("下次连接重试"), a)

    def test_pdfium_renders_translucent_highlight_and_printable_label(self):
        from PIL import ImageChops, ImageStat
        from pypdfium2 import PdfDocument

        self.path.write_bytes(sample_pdf("Folio external reader"))
        for kind in ("highlight", "label", "ink"):
            mark = self.mark(kind)
            self.lib.write_mark("example", mark, str(mark.id), 0)
            with PdfDocument(self.path) as document:
                page = document[0]
                plain = page.render(scale=2, draw_annots=False).to_pil().convert("RGB")
                marked = page.render(scale=2, draw_annots=True).to_pil().convert("RGB")
            self.assertIsNotNone(ImageChops.difference(plain, marked).getbbox())
            area = marked.crop((162, 302, 398, 382))
            if kind == "label":
                self.assertGreater(max(ImageStat.Stat(area).stddev), 8)
            if kind == "highlight":
                # The blue channel stays above the raw fill's 106 on white paper.
                self.assertGreater(area.getpixel((30, 30))[2], 165)
            self.lib.write_mark("example", None, str(mark.id), 1)

    def test_overlapping_pdf_quads_have_one_fill(self):
        from pypdfium2 import PdfDocument

        self.path.write_bytes(sample_pdf("Highlight opacity"))
        mark = self.mark("highlight")
        mark.segments[0].rects = [(0.2, 0.25, 0.45, 0.3), (0.35, 0.25, 0.5, 0.3)]
        self.lib.write_mark("example", mark, str(mark.id), 0)
        with PdfDocument(self.path) as doc:
            image = doc[0].render(scale=1, draw_annots=True).to_pil().convert("RGB")
            fill = image.getpixel((100, 165))
            self.assertNotEqual(fill, (255, 255, 255))
            self.assertEqual(fill, image.getpixel((160, 165)))

    def test_margin_note_renders_and_edits_round_trip(self):
        from PIL import ImageChops
        from pypdfium2 import PdfDocument

        for angle in (0, 90, 180, 270):
            self.path.write_bytes(sample_pdf("Body text only", rotation=angle))
            mark = self.mark("highlight")
            key = str(mark.id)
            saved = self.lib.write_mark("example", mark, key, 0)
            margin = saved["margin"]
            self.assertTrue(margin)
            self.assertEqual(self.lib.list_marks("example")[0]["margin"], margin)
            with PdfDocument(self.path) as doc:
                page = doc[0]
                self.assertNotIn("中文笔记", page.get_textpage().get_text_bounded())
                base = page.render(scale=2, draw_annots=False).to_pil().convert("RGB")
                annotated = (
                    page.render(scale=2, draw_annots=True).to_pil().convert("RGB")
                )
                x, y, r, b = margin["rect"]
                bounds = (
                    int(x * base.width),
                    int(y * base.height),
                    int(r * base.width),
                    int(b * base.height),
                )
                self.assertIsNotNone(
                    ImageChops.difference(base, annotated).crop(bounds).getbbox()
                )
            mark.text = "这是一段比较长的批注。" * 6
            self.assertIsNone(self.lib.write_mark("example", mark, key, 1)["margin"])
            self.assertEqual(len(PdfReader(self.path).pages[0].annotations), 1)
            self.lib.write_mark("example", None, key, 2)
            self.assertFalse(PdfReader(self.path).pages[0].annotations)

    def test_neighboring_notes_use_separate_clear_space(self):
        first, second = self.mark("highlight"), self.mark("highlight")
        a, b = [
            self.lib.write_mark("example", m, str(m.id), 0)["margin"]["rect"]
            for m in (first, second)
        ]
        self.assertTrue(a[3] <= b[1] or b[3] <= a[1])
        from margin_notes import locate

        self.assertIsNone(locate("边上没有空白", a, (400, 600, [(0, 0, 1, 1)])))

    def test_invalid_page_leaves_pdf_intact(self):
        mark = self.mark("highlight")
        mark.segments[0].page = 2
        with self.assertRaises(self.lib.Problem):
            self.lib.write_mark("example", mark, str(mark.id), 0)
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_malformed_metadata_does_not_hide_other_notes(self):
        mark = self.mark("highlight")
        self.lib.write_mark("example", mark, str(mark.id), 0)
        writer = PdfWriter(self.path, incremental=True)
        native = Text(rect=(10, 10, 50, 50), text="外部笔记")
        native[NameObject("/Qingjing")] = TextStringObject("broken")
        writer.add_annotation(0, native)
        writer.write(self.path)
        self.assertEqual(
            [m["id"] for m in self.lib.list_marks("example")], [str(mark.id)]
        )

    def test_legacy_chinese_annotations_can_be_edited_then_deleted(self):
        fixture = Path(__file__).resolve().parents[1] / "tests/fixtures/legacy-mark.pdf"
        self.path.write_bytes(fixture.read_bytes())
        (old,) = self.lib.list_marks("example")
        self.assertEqual(old["text"], "旧版批注")
        mark = self.lib.Mark.model_validate({**old, "text": "更新后"})
        self.lib.write_mark("example", mark, old["id"], 1)
        self.assertEqual(self.lib.list_marks("example")[0]["text"], "更新后")
        self.lib.write_mark("example", None, old["id"], 2)
        self.assertFalse(PdfReader(self.path).pages[0].annotations)

    def test_pdfium_discretionary_break_matches_the_unbroken_word(self):
        from pdf_text import normalize

        self.assertEqual(normalize("cooper\x02\r\native"), normalize("cooperative"))
        self.assertEqual(normalize("diﬀerent"), normalize("different"))

    def test_rotated_quote_matches_the_visual_position_and_rejects_ambiguity(self):
        for angle in (0, 90, 180, 270):
            self.path.write_bytes(
                sample_pdf("alpha unique phrase alpha", rotation=angle)
            )
            segment = self.lib.find_quote("example", 1, "UNIQUE phrase")
            self.assertTrue(segment.rects)
            left, t, r, b = segment.rects[0]
            self.assertTrue(0 <= left < r <= 1 and 0 <= t < b <= 1)
            self.assertTrue(
                {0: t < 0.15, 90: left > 0.8, 180: t > 0.8, 270: left < 0.15}[angle]
            )
            with self.assertRaises(self.lib.Problem):
                self.lib.find_quote("example", 1, "alpha")


if __name__ == "__main__":
    unittest.main()
