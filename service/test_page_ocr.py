"""The selection fallback runs without a network service or modified PDFs."""

import tempfile
import unittest
from pathlib import Path
from subprocess import TimeoutExpired
from unittest.mock import patch

from page_ocr import recognize_page, text_lines
from pdf_test_helpers import sample_pdf


class PageOCRTests(unittest.TestCase):
    def test_preserves_column_gaps_and_normalizes_display_coordinates(self):
        words = [
            (10, 20, 15, 10, "One"),
            (29, 21, 16, 9, "line"),
            (70, 20, 19, 10, "Two"),
            (92, 30, 12, 10, "outside"),
        ]
        tsv = "\n".join(
            f"5\t1\t1\t1\t1\t1\t{x}\t{y}\t{w}\t{h}\t95\t{text}"
            for x, y, w, h, text in words
        )
        self.assertEqual(
            text_lines(tsv, 100, 200),
            [["One line", 0.1, 0.1, 0.45, 0.15], ["Two", 0.7, 0.1, 0.89, 0.15]],
        )

    def test_missing_engine_and_timeout_leave_pdf_unchanged(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "test.pdf"
            source = sample_pdf("Example")
            path.write_bytes(source)
            with patch("page_ocr.shutil.which", return_value=None):
                self.assertEqual(recognize_page(path, 1), [])
            with (
                patch("page_ocr.shutil.which", return_value="tesseract"),
                patch(
                    "page_ocr.subprocess.run",
                    side_effect=TimeoutExpired("tesseract", 25),
                ) as run,
            ):
                self.assertEqual(recognize_page(path, 0), [])
                self.assertEqual(recognize_page(path, 99), [])
                self.assertEqual(recognize_page(path, 1), [])
                run.assert_called_once()
            self.assertEqual(path.read_bytes(), source)
