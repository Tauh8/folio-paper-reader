"""Exercise the HTTP requests made by the reader against disposable PDF files."""

import os
import tempfile
import unittest
from contextlib import ExitStack
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from pypdf import PdfReader

from pdf_test_helpers import sample_pdf


class LibraryApiTests(unittest.TestCase):
    def setUp(self):
        stack = self.enterContext(ExitStack())
        root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        lib, state = root / "library", root / "state"
        uploads = lib / "uploads"
        uploads.mkdir(parents=True)
        state.mkdir()
        stack.enter_context(
            patch.dict(
                os.environ,
                READER_LIBRARY=str(lib),
                READER_STATE=str(state),
                READER_SERVICE_TOKEN="test",
            )
        )
        import app
        import library

        stack.enter_context(patch.multiple(app, LIB=lib, STATE=state, TOKEN="test"))
        stack.enter_context(
            patch.multiple(library, LIB=lib, UPLOADS=uploads, STATE=state)
        )
        self.client = stack.enter_context(
            TestClient(app.app, headers={"X-Reader-Token": "test"})
        )
        self.url = "/papers/test"
        self.uploads = uploads

    def pdf(self, text, password=False):
        return sample_pdf(text, password=password)

    def upload(self, data):
        return self.client.post(self.url + "/import", content=data)

    def test_corrupt_empty_and_locked_uploads_leave_no_entry(self):
        for data in (b"broken", b"", self.pdf("protected", True)):
            with self.subTest(size=len(data)):
                self.assertEqual(self.upload(data).status_code, 422)
                self.assertEqual(list(self.uploads.iterdir()), [])

    def test_location_only_reports_available_actions(self):
        import app

        url = "/papers/xlj-9/location"
        self.assertEqual(self.client.get(url).status_code, 404)
        papers = self.uploads.parent / "papers"
        papers.mkdir()
        (papers / "9.pdf").write_bytes(b"no PDF parsing required")
        with patch.object(app, "DESKTOP", False):
            self.assertEqual(
                self.client.get(url).json(), {"desktop": None, "source": False}
            )
        with (
            patch.object(app, "DESKTOP", True),
            patch.dict(os.environ, READER_IMPORT_SOURCE=str(papers)),
        ):
            self.assertFalse(self.client.get(url).json()["source"])
            os.environ["READER_IMPORT_SOURCE"] = str(self.uploads)
            (self.uploads / "9.pdf").write_bytes(b"original")
            self.assertTrue(self.client.get(url).json()["source"])
            with (
                patch("platform.system", return_value="Darwin"),
                patch("subprocess.run") as run,
            ):
                for action, args in [
                    ("open", [str(papers / "9.pdf")]),
                    ("reveal", ["-R", str(papers / "9.pdf")]),
                    ("source", [str(self.uploads / "9.pdf")]),
                ]:
                    res = self.client.post(f"/papers/xlj-9/desktop/{action}")
                    self.assertEqual(res.status_code, 200)
                    run.assert_called_once_with(["open", *args], check=True)
                    run.reset_mock()

    def test_import_retry_conflict_range_and_download(self):
        source = self.pdf("paper one")
        self.assertEqual(self.upload(source).status_code, 200)
        self.assertEqual(self.upload(source).status_code, 200)
        self.assertEqual(self.upload(self.pdf("paper two")).status_code, 409)
        self.assertEqual(self.client.head(self.url + "/file").status_code, 200)
        partial = self.client.get(self.url + "/file", headers={"Range": "bytes=0-4"})
        self.assertEqual((partial.status_code, partial.content), (206, b"%PDF-"))
        export = self.client.get(self.url + "/file?download=true")
        self.assertIn("attachment", export.headers["content-disposition"])
        self.assertEqual(export.content, source)

    def test_ocr_reads_the_requested_library_page_without_rewriting_it(self):
        source = self.pdf("Paper")
        self.assertEqual(self.upload(source).status_code, 200)
        lines = [["Paper", 0.12, 0.08, 0.25, 0.1]]
        with patch("app.recognize_page", return_value=lines) as recognize:
            self.assertEqual(self.client.post("/papers/missing/ocr/1").status_code, 404)
            response = self.client.post(self.url + "/ocr/1")
            self.assertEqual(response.json(), lines)
            recognize.assert_called_once_with(self.uploads / "test.pdf", 1)
        self.assertEqual(self.client.get(self.url + "/file").content, source)

    def test_two_readers_edit_delete_and_repeat_import_after_annotation(self):
        source = self.pdf("paper with notes")
        self.assertEqual(self.upload(source).status_code, 200)
        mid = str(uuid4())
        endpoint = self.url + "/marks/" + mid
        mark = {
            "id": mid,
            "kind": "highlight",
            "revision": 0,
            "text": "first",
            "segments": [{"page": 1, "rects": [[0.1, 0.2, 0.5, 0.3]]}],
        }
        self.assertEqual(self.client.put(endpoint, json=mark).status_code, 200)
        self.assertEqual(self.upload(source).status_code, 200)
        mark.update(revision=1, text="newer")
        self.assertEqual(self.client.put(endpoint, json=mark).status_code, 200)
        mark["text"] = "stale"
        self.assertEqual(self.client.put(endpoint, json=mark).status_code, 409)
        self.assertEqual(
            self.client.delete(endpoint, params={"revision": 1}).status_code, 409
        )
        page = PdfReader(BytesIO(self.client.get(self.url + "/file").content)).pages[0]
        self.assertEqual(
            [n.get_object()["/Contents"] for n in page.annotations], ["newer", "newer"]
        )
        for _ in range(2):
            self.assertEqual(
                self.client.delete(endpoint, params={"revision": 2}).status_code, 200
            )
        self.assertEqual(self.client.get(self.url + "/marks").json()["marks"], [])
