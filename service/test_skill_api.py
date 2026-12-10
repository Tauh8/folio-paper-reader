"""Unit tests for Folio's external AI Agent Skill & local library API."""

from __future__ import annotations

import importlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

from pypdf import PdfWriter


class SkillApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.lib = self.root / "library"
        self.state = self.root / "state"
        self.lib.mkdir(parents=True, exist_ok=True)
        self.state.mkdir(parents=True, exist_ok=True)
        (self.lib / "catalog.json").write_text(
            json.dumps({"folders": ["01-AI"], "papers": []}), encoding="utf-8"
        )
        os.environ["READER_LIBRARY"] = str(self.lib)
        os.environ["READER_STATE"] = str(self.state)
        os.environ["READER_SERVICE_TOKEN"] = "test-token"

        service_dir = str(Path(__file__).resolve().parent)
        if service_dir not in sys.path:
            sys.path.insert(0, service_dir)

        import library as lib_mod
        import skill_api as skill_mod

        importlib.reload(lib_mod)
        importlib.reload(skill_mod)
        self.skill = skill_mod

        # Create a real valid 2-page PDF fixture
        self.sample_pdf = self.root / "sample_paper.pdf"
        writer = PdfWriter()
        writer.add_blank_page(width=612, height=792)
        writer.add_blank_page(width=612, height=792)
        writer.add_metadata(
            {"/Title": "Test Vector Search Paper", "/Author": "Ada Lovelace"}
        )
        with self.sample_pdf.open("wb") as f:
            writer.write(f)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_skill_info_and_package(self) -> None:
        info = self.skill.skill_info()
        self.assertTrue(info["ok"])
        self.assertEqual(info["skillName"], "folio-paper-manager")
        self.assertIn("folio-paper-manager", info["skillMarkdown"])
        self.assertEqual(info["paperCount"], 0)
        self.assertEqual(info["folderCount"], 1)

    def test_arxiv_id_extraction(self) -> None:
        self.assertEqual(
            self.skill._extract_arxiv_id("https://arxiv.org/abs/2308.15136v2"),
            "2308.15136v2",
        )
        self.assertEqual(
            self.skill._extract_arxiv_id("2401.12345"),
            "2401.12345",
        )
        self.assertIsNone(self.skill._extract_arxiv_id("https://example.com/paper.pdf"))

    def test_local_import_dedupe_and_batch_organize(self) -> None:
        import asyncio

        res1 = asyncio.run(
            self.skill.import_paper_from_local(
                self.skill.ImportLocalBody(
                    path=str(self.sample_pdf),
                    folder="01-AI / 1.1-Retrieval",
                    translatedTitle="测试向量检索论文",
                    venue="SIGMOD",
                    year=2026,
                )
            )
        )
        self.assertTrue(res1["ok"])
        self.assertFalse(res1["duplicate"])
        pid = res1["paper"]["id"]
        self.assertEqual(res1["paper"]["pages"], 2)
        self.assertEqual(res1["paper"]["title"], "Test Vector Search Paper")
        self.assertTrue((self.lib / "uploads" / f"{pid}.pdf").is_file())

        # Re-importing the exact same PDF deduplicates cleanly
        res2 = asyncio.run(
            self.skill.import_paper_from_local(
                self.skill.ImportLocalBody(
                    path=str(self.sample_pdf),
                    folder="01-AI / 1.1-Retrieval",
                )
            )
        )
        self.assertTrue(res2["duplicate"])
        self.assertEqual(res2["paper"]["id"], pid)

        # Batch organize moves paper and updates metadata
        org = self.skill.batch_organize_papers(
            self.skill.BatchOrganizeBody(
                updates=[
                    self.skill.BatchUpdateItem(
                        id=pid,
                        folder="01-AI / 1.2-Quantization",
                        venue="VLDB",
                    )
                ]
            )
        )
        self.assertEqual(org["updatedCount"], 1)
        listed = self.skill.list_papers(
            folder="01-AI / 1.2-Quantization", q="向量", limit=10
        )
        self.assertEqual(listed["total"], 1)
        self.assertEqual(listed["papers"][0]["venue"], "VLDB")


if __name__ == "__main__":
    unittest.main()
