import test from "node:test";
import assert from "node:assert/strict";
import { blank, removePaper } from "../app/desk/data.ts";
import { trash, restorePaper, mergePaper } from "../app/desk/organize.ts";
import {
  addPaperTags,
  removePaperTag,
  allTagsWithCounts,
  addSmartTagView,
  matchesSmartTagView,
  effectiveReadingStatus,
  setReadingStatus,
  linkPapers,
  unlinkPapers,
  relatedPaperIds,
  normalizeVenue,
  splitAuthors,
  buildRelationGraph,
  recommendedAuthorThreshold,
  normalizeTableColumnPrefs,
  toggleTableColumn,
  moveTableColumn,
  visibleTableColumns,
  DEFAULT_TABLE_COLUMN_PREFS,
} from "../app/desk/libraryMeta.ts";
import {
  BarnesHutTree,
  SpatialGrid,
  buildFlatGraphState,
  computeGraphBounds,
  stepBarnesHut,
} from "../app/desk/graphEngine.ts";
import {
  formatScholarBadges,
  scholarSortScore,
  scholarQueryName,
} from "../app/desk/easyscholar.ts";

const samplePapers = [
  {
    id: "p1",
    title: "Attention Is All You Need",
    authors: "Ashish Vaswani, Noam Shazeer, Jakob Uszkoreit",
    venue: "NeurIPS 2017",
    year: 2017,
    pages: 15,
    sourceUrl: "",
    pdfUrl: "",
    folder: "NLP",
    outline: [],
  },
  {
    id: "p2",
    title: "BERT: Pre-training of Deep Bidirectional Transformers",
    authors: "Jacob Devlin, Ming-Wei Chang, Ashish Vaswani",
    venue: "NAACL 2019",
    year: 2019,
    pages: 16,
    sourceUrl: "",
    pdfUrl: "",
    folder: "NLP",
    outline: [],
  },
  {
    id: "p3",
    title: "Deep Residual Learning for Image Recognition",
    authors: "Kaiming He, Xiangyu Zhang, Shaoqing Ren",
    venue:
      "Proceedings of the IEEE/CVF Conference on Computer Vision and Pattern Recognition 2016",
    year: 2016,
    pages: 12,
    sourceUrl: "",
    pdfUrl: "",
    folder: "CV",
    outline: [],
  },
  {
    id: "p4",
    title: "Fast Scaling Vision Transformers",
    authors: "Alexey Dosovitskiy, Lucas Beyer",
    venue: "Advances in Neural Information Processing Systems 2021",
    year: 2021,
    pages: 14,
    sourceUrl: "",
    pdfUrl: "",
    folder: "CV",
    outline: [],
  },
];

test("tags CRUD and smart multi-tag AND collections", () => {
  let state = addPaperTags(blank, ["p1", "p2"], ["#Transformer", "核心精读"]);
  state = addPaperTags(state, ["p1"], ["Baseline"]);
  const counts = allTagsWithCounts(state, samplePapers);
  assert.equal(counts.find((t) => t.name === "Transformer")?.count, 2);
  assert.equal(counts.find((t) => t.name === "Baseline")?.count, 1);

  state = addSmartTagView(state, "核心 Baseline", ["Transformer", "Baseline"]);
  const sv = state.smartTagViews?.[0];
  assert.ok(sv);
  assert.equal(matchesSmartTagView(state, "p1", sv), true);
  assert.equal(matchesSmartTagView(state, "p2", sv), false);

  state = removePaperTag(state, ["p1"], "Baseline");
  assert.equal(matchesSmartTagView(state, "p1", sv), false);
});

test("bidirectional paper relations stay symmetric across trash/restore and clean on permanent remove", () => {
  let state = linkPapers(blank, "p1", "p3");
  assert.deepEqual(relatedPaperIds(state, "p1"), ["p3"]);
  assert.deepEqual(relatedPaperIds(state, "p3"), ["p1"]);

  // Trash preserves relations for restore
  const trashed = trash(state, ["p3"]);
  assert.deepEqual(relatedPaperIds(trashed, "p1"), ["p3"]);
  const restored = restorePaper(trashed, "p3");
  assert.deepEqual(relatedPaperIds(restored, "p3"), ["p1"]);

  // Permanent removal cleans inbound edges
  const purged = removePaper(state, "p3");
  assert.deepEqual(relatedPaperIds(purged, "p1"), []);
  assert.deepEqual(relatedPaperIds(purged, "p3"), []);

  // Unlink removes both sides
  const unlinked = unlinkPapers(state, "p1", "p3");
  assert.deepEqual(relatedPaperIds(unlinked, "p1"), []);
  assert.deepEqual(relatedPaperIds(unlinked, "p3"), []);

  // Merge migrates tags & relations
  let mState = addPaperTags(
    linkPapers(blank, "p2", "p3"),
    ["p2"],
    ["合并标签"],
  );
  mState = mergePaper(mState, samplePapers[0], samplePapers[1]);
  assert.ok(mState.tags?.p1?.includes("合并标签"));
  assert.ok(relatedPaperIds(mState, "p1").includes("p3"));
});

test("reading status derives from visits unless explicitly set", () => {
  assert.equal(effectiveReadingStatus(blank, "p1"), "unread");
  const visited = { ...blank, visits: { p1: { page: 3, time: 100 } } };
  assert.equal(effectiveReadingStatus(visited, "p1"), "reading");
  const done = setReadingStatus(visited, ["p1"], "done");
  assert.equal(effectiveReadingStatus(done, "p1"), "done");
});

test("venue canonicalization and relation graph hubs (authors, venues, manual)", () => {
  assert.equal(normalizeVenue("NeurIPS 2017")?.display, "NeurIPS");
  assert.equal(
    normalizeVenue("Advances in Neural Information Processing Systems 2021")
      ?.display,
    "NeurIPS",
  );
  assert.equal(
    normalizeVenue(
      "Proceedings of the IEEE/CVF Conference on Computer Vision and Pattern Recognition 2016",
    )?.display,
    "CVPR",
  );
  assert.equal(scholarQueryName("arXiv 2024"), "");
  assert.equal(
    scholarQueryName("CVPR 2024"),
    "IEEE/CVF Conference on Computer Vision and Pattern Recognition",
  );
  assert.deepEqual(splitAuthors("Alice Smith, Bob Lee and Carol Wu et al."), [
    "Alice Smith",
    "Bob Lee",
    "Carol Wu",
  ]);

  const state = linkPapers(blank, "p2", "p3");
  const graph = buildRelationGraph(samplePapers, state, {
    showAuthors: true,
    showVenues: true,
    showManual: true,
  });
  // Shared exact author: Ashish Vaswani (p1 & p2)
  assert.equal(graph.stats.authors, 1);
  // Shared normalized venue: NeurIPS (p1 & p4)
  assert.equal(graph.stats.venues, 1);
  // Manual link: p2 <-> p3
  assert.equal(graph.stats.manualLinks, 1);
  assert.ok(
    graph.nodes.some(
      (n) => n.kind === "author" && n.label === "Ashish Vaswani",
    ),
  );
  assert.ok(
    graph.nodes.some((n) => n.kind === "venue" && n.label === "NeurIPS"),
  );
  assert.ok(
    graph.edges.some(
      (e) =>
        e.kind === "manual" &&
        ((e.source === "paper:p2" && e.target === "paper:p3") ||
          (e.source === "paper:p3" && e.target === "paper:p2")),
    ),
  );

  // Toggling off authors/venues keeps only manual edges
  const manualOnly = buildRelationGraph(samplePapers, state, {
    showAuthors: false,
    showVenues: false,
    showManual: true,
  });
  assert.equal(manualOnly.stats.authors, 0);
  assert.equal(manualOnly.stats.venues, 0);
  assert.equal(manualOnly.edges.length, 1);
});

test("customizable table columns lock title, support toggle and reorder", () => {
  const prefs = normalizeTableColumnPrefs(DEFAULT_TABLE_COLUMN_PREFS);
  const locked = toggleTableColumn(prefs, "title");
  assert.ok(visibleTableColumns(locked).some((c) => c.id === "title"));

  const withRemark = toggleTableColumn(prefs, "remark");
  assert.ok(visibleTableColumns(withRemark).some((c) => c.id === "remark"));

  const moved = moveTableColumn(prefs, "year", -1);
  assert.equal(moved.order.indexOf("year"), prefs.order.indexOf("year") - 1);
});

test("EasyScholar badge formatting and rank sorting", () => {
  const tpami = {
    query: "TPAMI",
    found: true,
    fetchedAt: 100,
    official: {
      ccf: "A",
      sciUp: "计算机科学1区",
      sciUpTop: "是",
      jcr: "Q1",
      sciif: "20.8",
    },
  };
  const mid = {
    query: "Workshop",
    found: true,
    fetchedAt: 100,
    official: { ccf: "C", jcr: "Q3", sciif: "2.1" },
  };
  const badges = formatScholarBadges(tpami, ["ccf", "sciUp", "jcr", "sciif"]);
  assert.deepEqual(
    badges.map((b) => b.label),
    ["CCF A", "中科院1区 Top", "JCR Q1", "IF 20.8"],
  );
  assert.ok(scholarSortScore(tpami) > scholarSortScore(mid));
  assert.equal(scholarSortScore(undefined), -1);
});

test("3,200-paper scale benchmark: Barnes-Hut O(N log N) layout, spatial grid, and ego-graph stay fast and bounded", () => {
  const venues = [
    "NeurIPS 2024",
    "ICML 2024",
    "ICLR 2024",
    "CVPR 2024",
    "ACL 2024",
    "SIGIR 2024",
    "VLDB 2024",
    "KDD 2024",
    "",
    "",
  ];
  const hugePapers = Array.from({ length: 3200 }, (_, i) => {
    const a1 = `Author ${(i % 600) + 1}`;
    const a2 = i % 3 === 0 ? `Lead ${(i % 140) + 1}` : `Unique ${i}`;
    return {
      id: `hp-${i}`,
      title: `Large-Scale Retrieval Study #${i}`,
      authors: `${a1}, ${a2}`,
      venue: i < 320 ? "NeurIPS 2024" : venues[i % venues.length],
      year: 2020 + (i % 6),
      pages: 12,
      sourceUrl: "",
      pdfUrl: "",
      folder: "VectorDB",
      outline: [],
    };
  });

  let state = blank;
  for (let i = 0; i < 40; i++) {
    state = linkPapers(state, `hp-${i}`, `hp-${i + 1}`);
  }

  assert.equal(recommendedAuthorThreshold(3200), 4);
  assert.equal(recommendedAuthorThreshold(50), 2);

  const t0 = performance.now();
  const graph = buildRelationGraph(hugePapers, state, {
    showAuthors: true,
    showVenues: true,
    showManual: true,
    minAuthorPapers: 4,
    hideIsolated: true,
  });
  const buildMs = performance.now() - t0;
  assert.ok(
    buildMs < 500,
    `3,200-paper buildRelationGraph must finish quickly, took ${buildMs.toFixed(1)}ms`,
  );
  assert.equal(graph.stats.totalPapers, 3200);
  assert.ok(graph.nodes.length >= 2500);
  assert.ok(graph.edges.length >= 3000);

  // Run 10 Barnes-Hut O(N log N) iterations across thousands of nodes
  const flat = buildFlatGraphState({ nodes: graph.nodes, edges: graph.edges });
  const tree = new BarnesHutTree(flat.count * 2);
  const stack = new Int32Array(flat.count * 2);
  const t1 = performance.now();
  for (let s = 0; s < 10; s++) {
    stepBarnesHut(flat, tree, stack, 0.7 - s * 0.05);
  }
  const simMs = performance.now() - t1;
  assert.ok(
    simMs < 1500,
    `10 Barnes-Hut steps on ${flat.count} nodes should run rapidly, took ${simMs.toFixed(1)}ms`,
  );

  // All coordinates must stay finite and well-bounded (never exploding to Infinity/NaN)
  for (let i = 0; i < flat.count; i++) {
    assert.ok(
      Number.isFinite(flat.x[i]) && Math.abs(flat.x[i]) < 20_000,
      `Node ${i} x out of bounds: ${flat.x[i]}`,
    );
    assert.ok(
      Number.isFinite(flat.y[i]) && Math.abs(flat.y[i]) < 20_000,
      `Node ${i} y out of bounds: ${flat.y[i]}`,
    );
  }

  const bounds = computeGraphBounds(flat.x, flat.y, flat.count);
  assert.ok(bounds.width > 140 && bounds.height > 140);

  // SpatialGrid O(1) hit-testing finds exact target node
  const grid = new SpatialGrid(48);
  grid.rebuild(flat.x, flat.y, flat.count);
  const probeIdx = 12;
  const hit = grid.hitTest(
    flat.x[probeIdx],
    flat.y[probeIdx],
    flat.x,
    flat.y,
    flat.radius,
    4,
  );
  assert.equal(hit, probeIdx);

  // Local Ego-Graph isolates a clean 1-hop neighborhood around a paper
  const ego = buildRelationGraph(hugePapers, state, {
    showAuthors: true,
    showVenues: true,
    showManual: true,
    minAuthorPapers: 4,
    focusNodeId: "paper:hp-0",
    focusHops: 1,
  });
  assert.ok(ego.nodes.length >= 2 && ego.nodes.length < 30);
  assert.ok(ego.nodes.some((n) => n.id === "paper:hp-0"));
});
