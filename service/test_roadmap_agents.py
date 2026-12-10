"""Tests for the multi-agent per-paper Research Roadmap engine."""

from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

# Ensure isolated library & state directories before importing library/roadmap_agents
_TMP = tempfile.TemporaryDirectory()
os.environ.setdefault("READER_LIBRARY", str(Path(_TMP.name) / "lib"))
os.environ.setdefault("READER_STATE", str(Path(_TMP.name) / "state"))
os.environ.setdefault("READER_SERVICE_TOKEN", "test-token")
Path(os.environ["READER_LIBRARY"]).mkdir(parents=True, exist_ok=True)
Path(os.environ["READER_STATE"]).mkdir(parents=True, exist_ok=True)

SERVICE_DIR = str(Path(__file__).resolve().parent)
if SERVICE_DIR not in sys.path:
    sys.path.insert(0, SERVICE_DIR)

import roadmap_agents as ra  # noqa: E402


class RoadmapAgentsTest(unittest.TestCase):
    def test_parse_json_object_handles_fences_preamble_and_trailing_commas(self):
        raw = '好的，以下是结果：\n```json\n{"title": "向量检索", "stages": [{"id": "s1",}],}\n```\n说明完毕。'
        parsed = ra.parse_json_object(raw)
        self.assertEqual(parsed["title"], "向量检索")
        self.assertEqual(parsed["stages"][0]["id"], "s1")

    def test_full_multi_agent_pipeline_covers_all_75_papers_and_uses_cache(self):
        papers = [
            ra.PaperMeta(
                id=f"xlj-{i}",
                title=f"Vector Index Method {i}: Graph & Quantization",
                authors=f"Author {i}",
                venue="SIGMOD" if i % 2 == 0 else "VLDB",
                year=2018 + (i % 7),
                abstract=f"We study scalable vector indexing method {i}.",
            )
            for i in range(1, 76)
        ]
        req = ra.RoadmapRequest(
            folder="01-向量索引与检索系统",
            instruction="按方法流派分类",
            papers=papers,
        )

        llm_calls = {"reader": 0, "architect": 0, "batch": 0}

        async def fake_llm_json(
            client,
            api_key,
            system,
            user_payload,
            *,
            max_tokens=2048,
            temperature=0.15,
            retries=3,
            job=None,
        ):
            if system == ra.PAPER_READER_SYSTEM:
                llm_calls["reader"] += 1
                pid = user_payload["paperId"]
                idx = int(pid.split("-")[1])
                fam = ["图索引", "量化压缩", "混合检索", "系统与硬件"][idx % 4]
                return {
                    "headline": f"向量索引方法 {idx}",
                    "problem": f"解决高维检索瓶颈 {idx}",
                    "methodFamily": fam,
                    "takeaway": f"提出面向 {fam} 的高效检索方案 {idx}。",
                    "role": "core" if idx <= 10 else "method",
                    "importance": 5 if idx <= 12 else 3,
                    "keyConcepts": [fam, "ANN"],
                    "relatedCues": ["HNSW"],
                }
            if system == ra.ARCHITECT_SYSTEM:
                llm_calls["architect"] += 1
                return {
                    "title": "向量索引与检索系统 · 方法流派图谱",
                    "overview": "覆盖全部 75 篇向量检索论文的四大技术流派。",
                    "readingAdvice": "先读各流派核心必读论文。",
                    "stages": [
                        {
                            "id": "stage-1",
                            "order": 1,
                            "title": "图索引",
                            "folderName": "01 图索引",
                            "summary": "基于近邻图的检索方法",
                            "criteria": "图索引",
                            "accent": "emerald",
                            "clusters": [
                                {
                                    "id": "stage-1-c1",
                                    "title": "图结构理论",
                                    "folderName": "01 图结构理论",
                                    "summary": "图可导航性与剪枝",
                                    "criteria": "图索引",
                                },
                                {
                                    "id": "stage-1-c2",
                                    "title": "构图并行加速",
                                    "folderName": "02 构图并行加速",
                                    "summary": "并行构建优化",
                                    "criteria": "并行",
                                },
                            ],
                        },
                        {
                            "id": "stage-2",
                            "order": 2,
                            "title": "量化压缩",
                            "folderName": "02 量化压缩",
                            "summary": "乘积量化与标量量化",
                            "criteria": "量化压缩",
                            "accent": "indigo",
                        },
                        {
                            "id": "stage-3",
                            "order": 3,
                            "title": "混合检索",
                            "folderName": "03 混合检索",
                            "summary": "过滤与多模态检索",
                            "criteria": "混合检索",
                            "accent": "sky",
                        },
                        {
                            "id": "stage-4",
                            "order": 4,
                            "title": "系统与硬件",
                            "folderName": "04 系统与硬件",
                            "summary": "磁盘与 GPU 向量引擎",
                            "criteria": "系统与硬件",
                            "accent": "amber",
                        },
                    ],
                }
            llm_calls["batch"] += 1
            batch = user_payload["batchPapers"]
            # Intentionally drop 1 paper from LLM output to verify deterministic 100% coverage fallback
            assigns = []
            for idx, item in enumerate(batch):
                if llm_calls["batch"] == 1 and idx == 0:
                    continue
                stage_idx = (int(item["paperId"].split("-")[1]) % 4) + 1
                assigns.append(
                    {
                        "paperId": item["paperId"],
                        "stageId": f"stage-{stage_idx}",
                        "priority": "must"
                        if item["importance"] >= 5
                        else "recommended",
                        "role": item["role"],
                        "stageRank": idx + 1,
                    }
                )
            edges = []
            if len(batch) >= 2:
                edges.append(
                    {
                        "from": batch[0]["paperId"],
                        "to": batch[1]["paperId"],
                        "relation": "extends",
                        "label": "索引结构改进",
                    }
                )
            return {"assignments": assigns, "edges": edges}

        async def run_once():
            job = ra.RoadmapJob(job_id="test-job")
            with patch.object(ra, "call_llm_json", side_effect=fake_llm_json):
                await ra.run_roadmap_pipeline(job, req, "fake-key")
            events = []
            while not job.queue.empty():
                ev = job.queue.get_nowait()
                if ev is not None:
                    events.append(ev)
            return events

        # Run 1: all 75 papers read by dedicated Reader Sub-Agents
        events1 = asyncio.run(run_once())
        done_ev = next(e for e in events1 if e["type"] == "done")
        rm = done_ev["roadmap"]
        self.assertEqual(len(rm["nodes"]), 75)
        self.assertEqual({n["paperId"] for n in rm["nodes"]}, {p.id for p in papers})
        self.assertEqual(len(rm["stages"]), 4)
        self.assertGreaterEqual(len(rm["clusters"]), 4)
        self.assertTrue(all(n.get("clusterId") for n in rm["nodes"]))
        self.assertGreaterEqual(len(rm["edges"]), 3)
        self.assertEqual(llm_calls["reader"], 75)
        self.assertEqual(llm_calls["architect"], 1)
        self.assertEqual(llm_calls["batch"], 3)  # 75 / 25 = 3 batches

        # Run 2: all 75 cards hit persistent disk cache -> 0 new Reader Sub-Agent LLM calls!
        events2 = asyncio.run(run_once())
        done_ev2 = next(e for e in events2 if e["type"] == "done")
        self.assertEqual(done_ev2["stats"]["cachedCount"], 75)
        self.assertEqual(llm_calls["reader"], 75)
        self.assertEqual(llm_calls["architect"], 2)


if __name__ == "__main__":
    unittest.main()
