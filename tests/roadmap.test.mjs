import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFallbackRoadmap,
  computeReorganizationPlan,
  findRoadmapForFolder,
  findRoadmapForPaper,
  indexRoadmapPapers,
  normalizeRoadmap,
  roadmapToMarkdown,
  stageFolderPath,
} from "../app/desk/roadmap.ts";

const samplePapers = [
  {
    id: "p1",
    title: "Attention Is All You Need",
    translatedTitle: "注意力机制就是你所需要的全部",
    authors: "Ashish Vaswani et al.",
    year: 2017,
    venue: "NeurIPS",
    folder: "大模型基础",
  },
  {
    id: "p2",
    title: "BERT: Pre-training of Deep Bidirectional Transformers",
    translatedTitle: "BERT 深度双向预训练",
    authors: "Jacob Devlin et al.",
    year: 2019,
    venue: "NAACL",
    folder: "大模型基础",
  },
  {
    id: "p3",
    title: "A Comprehensive Survey of Retrieval-Augmented Generation",
    authors: "Yunfan Gao et al.",
    year: 2024,
    venue: "arXiv",
    folder: "大模型基础",
  },
  {
    id: "p4",
    title: "FlashAttention: Fast and Memory-Efficient Exact Attention System",
    authors: "Tri Dao et al.",
    year: 2022,
    venue: "NeurIPS",
    folder: "大模型基础",
  },
];

test("normalizeRoadmap guarantees 100% paper coverage and filters invalid IDs", () => {
  const raw = {
    title: "LLM 研究演进路线图",
    overview: "覆盖从核心架构到系统优化的演进路径",
    readingAdvice: "建议先读综述与 Transformer",
    stages: [
      {
        id: "s-core",
        title: "核心架构",
        folderName: "01 核心/架构:*",
        summary: "基础模型结构",
      },
    ],
    nodes: [
      {
        paperId: "p1",
        stageId: "s-core",
        role: "foundation",
        priority: "must",
        takeaway: "提出纯自注意力架构",
      },
      {
        paperId: "ghost-paper",
        stageId: "s-core",
        role: "core",
        priority: "must",
      },
    ],
    edges: [
      { from: "p1", to: "p2", relation: "extends", label: "双向预训练扩展" },
      { from: "p1", to: "p1", relation: "extends", label: "自环应过滤" },
      { from: "p1", to: "ghost-paper", relation: "extends", label: "无效目标" },
    ],
  };

  const rm = normalizeRoadmap(raw, "大模型基础", samplePapers, {});
  assert.equal(rm.status, "draft");
  assert.equal(rm.nodes.length, samplePapers.length);
  assert.deepEqual(
    new Set(rm.nodes.map((n) => n.paperId)),
    new Set(samplePapers.map((p) => p.id)),
  );
  assert.equal(rm.edges.length, 1);
  assert.equal(rm.edges[0].from, "p1");
  assert.equal(rm.edges[0].to, "p2");
  // Forbidden path separators must be sanitized out of folderName
  assert.ok(!rm.stages[0].folderName.includes("/"));
  assert.ok(!rm.stages[0].folderName.includes(":"));
});

test("buildFallbackRoadmap creates structured stages, edges, and reorganization plan", () => {
  const rm = buildFallbackRoadmap("大模型基础", samplePapers, {});
  assert.equal(rm.status, "draft");
  assert.ok(rm.stages.length >= 2);
  assert.equal(rm.nodes.length, samplePapers.length);
  assert.ok(rm.edges.length >= 1);

  const plan = computeReorganizationPlan(rm, samplePapers);
  assert.equal(plan.moves.length, samplePapers.length);
  assert.equal(plan.newFolders.length, rm.stages.length);
  for (const m of plan.moves) {
    assert.ok(m.to.startsWith("大模型基础 / "));
    assert.equal(m.changed, true);
  }
});

test("findRoadmapForFolder matches both root folder and reorganized child subfolders", () => {
  const draft = buildFallbackRoadmap("大模型基础", samplePapers, {});
  const approved = { ...draft, status: "approved" };
  const store = { [approved.folder]: approved };

  assert.equal(findRoadmapForFolder(store, "大模型基础")?.id, approved.id);
  const childFolder = stageFolderPath(approved.folder, approved.stages[0]);
  assert.equal(findRoadmapForFolder(store, childFolder)?.id, approved.id);
  assert.equal(findRoadmapForFolder(store, "其他无关文件夹"), undefined);
});

test("findRoadmapForPaper returns ordered reading neighbors only for approved roadmaps", () => {
  const draft = buildFallbackRoadmap("大模型基础", samplePapers, {});
  assert.equal(findRoadmapForPaper({ [draft.folder]: draft }, "p1"), null);

  const approved = { ...draft, status: "approved" };
  const store = { [approved.folder]: approved };
  const firstNodeId = approved.nodes.find((n) => n.order === 1).paperId;
  const secondNodeId = approved.nodes.find((n) => n.order === 2).paperId;

  const firstCtx = findRoadmapForPaper(store, firstNodeId);
  assert.ok(firstCtx);
  assert.equal(firstCtx.index, 0);
  assert.equal(firstCtx.previous, undefined);
  assert.equal(firstCtx.next?.paperId, secondNodeId);

  const secondCtx = findRoadmapForPaper(store, secondNodeId);
  assert.ok(secondCtx);
  assert.equal(secondCtx.index, 1);
  assert.equal(secondCtx.previous?.paperId, firstNodeId);
});

test("roadmapToMarkdown exports structured reading guide", () => {
  const rm = buildFallbackRoadmap("大模型基础", samplePapers, {});
  const md = roadmapToMarkdown(rm, samplePapers, {});
  assert.ok(md.includes(`# ${rm.title}`));
  assert.ok(md.includes("Attention Is All You Need"));
  assert.ok(md.includes("## 1. "));
  assert.ok(md.includes("### #01 "));
});

test("the library and reader agree when multiple plans contain a paper", () => {
  const plan = buildFallbackRoadmap("First", samplePapers, {});
  const first = { ...plan, status: "approved" };
  const other = {
    ...first,
    folder: "Second",
    nodes: [...first.nodes].reverse(),
  };
  const store = { draft: plan, first, other };
  const byPaper = indexRoadmapPapers(store);
  assert.equal(byPaper.size, samplePapers.length);
  for (const p of samplePapers) {
    const position = byPaper.get(p.id);
    assert.equal(position.roadmap, first);
    assert.deepEqual(position, findRoadmapForPaper(store, p.id));
  }
});
