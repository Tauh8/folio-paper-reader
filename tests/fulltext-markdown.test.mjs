import assert from "node:assert/strict";
import test from "node:test";
import { classifyPage } from "../app/desk/bodyLayout.ts";
import {
  buildPageBlocks,
  formatTranslationBatch,
  mergeDocumentPages,
  packTranslationBatches,
  parseTranslationBatchStream,
  serializeMarkdown,
} from "../app/desk/pdfMarkdown.ts";
import {
  normalizeEdgeSignature,
  orderNormalizedItems,
} from "../app/desk/readingOrder.ts";
import { buildZip } from "../app/desk/zipExport.ts";

function run(x, y, w, h, str, fontName = "body", extra = {}) {
  return {
    item: { str, fontName, width: w, height: h },
    index: extra.index ?? 0,
    x,
    y,
    w,
    h,
    col: extra.col ?? 0,
    line: extra.line ?? 0,
    prefix: "",
    rotated: extra.rotated ?? false,
    rotatedMargin: extra.rotatedMargin ?? false,
  };
}

test("classifyPage strips running chrome/arXiv stamps while separating captions, footnotes and merged multi-panel figures", () => {
  const width = 612;
  const height = 792;
  const raw = [
    // Running header & footer & vertical arXiv stamp (must be excluded completely)
    run(220, 32, 160, 8.5, "ICRA 2026 Proceedings", "header"),
    run(18, 320, 12, 10, "arXiv:2612.09771v1 [cs.RO] 6 Dec 2026", "meta", {
      rotated: true,
      rotatedMargin: true,
    }),
    run(295, 760, 14, 8.5, "1", "footer"),
    // Page 1 Title & authors
    run(110, 96, 390, 17, "Pinpointing Targets Beyond Line of Sight", "title"),
    run(150, 122, 310, 9.5, "Lihao Wang, Jienan Chen, Yunze Xiao", "author"),
    run(
      175,
      136,
      260,
      8.5,
      "Johns Hopkins University, Carnegie Mellon University",
      "affil",
    ),
    // Left column Abstract & body prose
    run(
      52,
      180,
      236,
      9.5,
      "Abstract—Robots that search for an object with a camera can",
      "body",
    ),
    run(
      52,
      192,
      236,
      9.5,
      "explore where it is likely to be, but they find targets in build-",
      "body",
    ),
    run(
      52,
      204,
      236,
      9.5,
      "ings only once they enter the camera view.",
      "body",
    ),
    run(52, 228, 120, 10.5, "I. INTRODUCTION", "heading"),
    run(
      52,
      246,
      236,
      9.5,
      "A robot asked to fetch a phone left somewhere at home",
      "body",
    ),
    run(
      52,
      258,
      236,
      9.5,
      "can search the places where phones are usually left.",
      "body",
    ),
    // Right column: two sub-panels above Fig. 1 caption, then prose
    run(
      322,
      294,
      234,
      8.5,
      "Fig. 1. Navigation to a Wi-Fi-emitting device beyond line",
      "caption",
    ),
    run(
      322,
      305,
      220,
      8.5,
      "of sight: the target phone is in another room.",
      "caption",
    ),
    run(
      322,
      330,
      236,
      9.5,
      "Existing wireless navigation methods train a policy in simu-",
      "body",
    ),
    run(
      322,
      342,
      236,
      9.5,
      "lation and reach the source of a signal in unseen scenes.",
      "body",
    ),
    // Academic footnote at bottom of left column (label 12)
    run(
      52,
      710,
      220,
      7.8,
      "1 Code available at https://example.org/wiligo",
      "footnote",
    ),
  ].map((item, idx) => ({ ...item, index: idx }));

  const { order, gutter } = orderNormalizedItems(raw, width, height, 1);

  // Two side-by-side panels inside Fig. 1 + bottom callout box + caption + footnote region
  const regions = [
    [11, 0.92, 0.16, 0.09, 0.84, 0.14], // doc_title
    [1, 0.88, 0.52, 0.21, 0.71, 0.31], // left figure panel
    [1, 0.86, 0.72, 0.21, 0.92, 0.31], // right figure panel
    [1, 0.75, 0.52, 0.32, 0.92, 0.355], // bottom callout box
    [6, 0.9, 0.52, 0.365, 0.92, 0.4], // figure_title
    [12, 0.84, 0.08, 0.87, 0.46, 0.92], // footnote
  ];

  const runningEdges = {
    headers: new Set([normalizeEdgeSignature("ICRA 2026 Proceedings")]),
    footers: new Set(),
  };

  const classified = classifyPage(order, regions, width, height, {
    pageNumber: 1,
    runningEdges,
    gutter,
    reorder: true,
  });

  // Multi-panel figure boxes above Fig. 1 should merge into ONE figure visual cleanly above caption.
  const figVisuals = classified.visuals.filter((v) => v.kind === "figure");
  assert.equal(figVisuals.length, 1);
  assert.ok(figVisuals[0].box[3] < classified.captions[0].box[1]);
  assert.equal(classified.captions.length, 1);
  assert.equal(classified.captions[0].kind, "figure");
  assert.equal(classified.footnotes.length, 1);

  const state = { inReferences: false };
  const blocks = buildPageBlocks(classified, regions, 1, width, height, state);

  // Verify chrome/header/footer/arXiv stamp are completely absent
  const allText = blocks.map((b) => b.text).join("\n");
  assert.ok(!allText.includes("ICRA 2026 Proceedings"));
  assert.ok(!allText.includes("arXiv:2612.09771v1"));

  // Verify title, meta, abstract heading, body prose (hyphen repaired!), paired figure+caption, footnote
  assert.equal(blocks[0].kind, "title");
  assert.equal(blocks[1].kind, "meta");
  assert.equal(blocks[1].skipTranslate, true);
  assert.ok(blocks.some((b) => b.kind === "heading" && b.text === "Abstract"));
  assert.ok(
    blocks.some(
      (b) =>
        b.kind === "paragraph" &&
        b.text.includes("buildings") &&
        b.text.includes("simulation"),
    ) ||
      (blocks.some(
        (b) => b.kind === "paragraph" && b.text.includes("buildings"),
      ) &&
        blocks.some(
          (b) => b.kind === "paragraph" && b.text.includes("simulation"),
        )),
  );

  const figIdx = blocks.findIndex((b) => b.kind === "figure");
  const capIdx = blocks.findIndex((b) => b.kind === "caption");
  assert.ok(figIdx >= 0 && capIdx === figIdx + 1);
  assert.equal(blocks[capIdx].captionFor, blocks[figIdx].id);
  assert.equal(blocks.at(-1).kind, "footnote");
  assert.ok(blocks.at(-1).text.includes("https://example.org/wiligo"));
});

test("mergeDocumentPages stitches cross-page split paragraphs without letting floating figures split sentences", () => {
  const page1 = [
    {
      id: "p1-b0",
      kind: "paragraph",
      page: 1,
      y: 0.82,
      col: 2,
      text: "Therefore, the direction a measurement indicates may be",
    },
    {
      id: "p1-b1",
      kind: "footnote",
      page: 1,
      y: 0.91,
      col: 1,
      text: "1 See appendix for details.",
    },
  ];
  const page2 = [
    {
      id: "p2-b0",
      kind: "figure",
      page: 2,
      y: 0.1,
      col: 0,
      text: "Fig. 2. Architecture",
      image: {
        asset: "p2-fig-1.png",
        width: 800,
        height: 400,
        box: [0.1, 0.1, 0.9, 0.35],
      },
      skipTranslate: true,
    },
    {
      id: "p2-b1",
      kind: "caption",
      page: 2,
      y: 0.36,
      col: 0,
      text: "Fig. 2. Architecture overview.",
      captionFor: "p2-b0",
    },
    {
      id: "p2-b2",
      kind: "paragraph",
      page: 2,
      y: 0.42,
      col: 1,
      text: "that of a reflection rather than of the device itself.",
    },
    {
      id: "p2-b3",
      kind: "heading",
      level: 2,
      page: 2,
      y: 0.55,
      col: 1,
      text: "References",
    },
    {
      id: "p2-b4",
      kind: "reference",
      page: 2,
      y: 0.6,
      col: 1,
      text: "[1] A. Vaswani et al., Attention Is All You Need, 2017.",
      skipTranslate: true,
    },
  ];

  const merged = mergeDocumentPages([page1, page2]);
  assert.equal(merged[0].kind, "paragraph");
  assert.equal(merged[0].page, 1);
  assert.equal(merged[0].endPage, 2);
  assert.equal(
    merged[0].text,
    "Therefore, the direction a measurement indicates may be that of a reflection rather than of the device itself.",
  );
  // Floating figure + caption remain cleanly after the stitched paragraph
  assert.ok(merged.some((b) => b.id === "p2-b0"));
  assert.ok(merged.some((b) => b.id === "p2-b1"));
  assert.ok(!merged.some((b) => b.id === "p2-b2"));
});

test("streaming batch translation prioritizes current page and parses partial markers cleanly", () => {
  const blocks = [
    {
      id: "p1-b0",
      kind: "paragraph",
      page: 1,
      y: 0.2,
      text: "First page text.",
    },
    {
      id: "p2-b0",
      kind: "figure",
      page: 2,
      y: 0.1,
      text: "Fig 1",
      skipTranslate: true,
    },
    {
      id: "p2-b1",
      kind: "paragraph",
      page: 2,
      y: 0.3,
      text: "Second page text.",
    },
    { id: "p3-b0", kind: "caption", page: 3, y: 0.4, text: "Fig. 2. Caption." },
    {
      id: "p4-b0",
      kind: "reference",
      page: 4,
      y: 0.5,
      text: "[1] Ref",
      skipTranslate: true,
    },
  ];

  const batches = packTranslationBatches(blocks, 2, 100, 2);
  assert.equal(batches.length, 2);
  // Page 2 & 3 blocks come before Page 1; figures and references are skipped.
  assert.deepEqual(
    batches[0].map((b) => b.id),
    ["p2-b1", "p3-b0"],
  );
  assert.deepEqual(
    batches[1].map((b) => b.id),
    ["p1-b0"],
  );

  const prompt = formatTranslationBatch(batches[0]);
  assert.ok(prompt.includes("[[B:p2-b1]]\nSecond page text."));
  assert.ok(prompt.includes("[[B:p3-b0]]\nFig. 2. Caption."));

  const partial = parseTranslationBatchStream(
    "[[B:p2-b1]]\n第二页正文。\n\n[[B:p3-b0]]\n图 2. 图注[[B:p3",
    ["p2-b1", "p3-b0"],
  );
  assert.equal(partial["p2-b1"], "第二页正文。");
  assert.equal(partial["p3-b0"], "图 2. 图注");
});

test("serializeMarkdown and buildZip produce valid bilingual Markdown with images", () => {
  const doc = {
    version: 1,
    paperId: "xlj-2",
    title: "Demo Paper",
    pages: 1,
    parsedPages: 1,
    language: "简体中文",
    academic: true,
    updatedAt: 1,
    blocks: [
      {
        id: "p1-b0",
        kind: "title",
        level: 1,
        page: 1,
        y: 0.05,
        text: "Demo Paper",
        translation: "示例论文",
      },
      {
        id: "p1-b1",
        kind: "figure",
        page: 1,
        y: 0.2,
        text: "Fig. 1. Overview",
        image: {
          asset: "p1-fig-1.png",
          width: 400,
          height: 200,
          box: [0.1, 0.2, 0.9, 0.4],
        },
        skipTranslate: true,
      },
      {
        id: "p1-b2",
        kind: "caption",
        page: 1,
        y: 0.41,
        text: "Fig. 1. Overview.",
        translation: "图 1. 概览。",
        captionFor: "p1-b1",
      },
      {
        id: "p1-b3",
        kind: "paragraph",
        page: 1,
        y: 0.5,
        text: "Hello world.",
        translation: "你好，世界。",
      },
    ],
  };

  const bilingualMd = serializeMarkdown(doc, "bilingual", "images/");
  assert.ok(bilingualMd.includes("# Demo Paper\n\n# 示例论文"));
  assert.ok(bilingualMd.includes("![Fig. 1. Overview](images/p1-fig-1.png)"));
  assert.ok(bilingualMd.includes("*Fig. 1. Overview.*\n\n*图 1. 概览。*"));
  assert.ok(bilingualMd.includes("Hello world.\n\n你好，世界。"));

  const translatedMd = serializeMarkdown(doc, "translated", "images/");
  assert.ok(!translatedMd.includes("Hello world."));
  assert.ok(translatedMd.includes("你好，世界。"));

  const zip = buildZip([
    { name: "示例论文.md", data: new TextEncoder().encode(bilingualMd) },
    {
      name: "images/p1-fig-1.png",
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
  ]);
  // Verify PKZIP magic & EOCD count == 2
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 12, true), 2);
});

test("systemic MD fixes: absorbs formula tags & overhanging glyphs, keeps 'where' above formula, preserves inline tall-math paragraphs, pairs IEEE/booktabs tables, and exports verified LaTeX", () => {
  const width = 612;
  const height = 792;
  const raw = [
    // Page 1 title with comma (must NEVER be dropped as author metadata!)
    run(
      80,
      72,
      450,
      13.5,
      "TopoFR, A Topology-Aware Face Recognition Framework",
      "title",
    ),
    run(140, 94, 330, 9.5, "Alice Smith¹, Bob Chen²", "author"),
    run(180, 108, 250, 8.5, "Example University", "affil"),
    // Paragraph with inline tall math (line spacing 1.75x bodyH must NOT split mid-sentence!)
    run(
      60,
      148,
      490,
      10,
      "For the perturbed samples, we denote the batch of training samples X = {x_i} and",
      "body",
    ),
    run(
      60,
      166,
      490,
      13,
      "the latent features extracted by F as Z = {f_i} for point clouds X and Z respectively.",
      "body",
    ),
    // "where" directly above display formula (4)
    run(60, 196, 36, 10, "where", "body"),
    // Display formula (4): overhanging left glyph "N" outside formula box + core "+ (a|0, Σ) = ..." + right-aligned "(4)"
    run(170, 224, 14, 12, "N", "math"),
    run(186, 224, 210, 22, "+(a|0, Σ) = 2N(a|0, Σ), a >= 0; 0, a < 0.", "math"),
    run(528, 224, 18, 10, "(4)", "body"),
    // Prose below formula (4)
    run(
      60,
      260,
      490,
      10,
      "U(0, Ω) is a uniform distribution defined on [0, Ω].",
      "body",
    ),
    // IEEE-style ALL-CAPS table caption without punctuation + booktabs header row above table box
    run(
      120,
      310,
      370,
      8.5,
      "TABLE II VERIFICATION ACCURACY (%) ON STANDARD BENCHMARKS.",
      "caption",
    ),
    run(110, 328, 390, 8.5, "Method  Venue  LFW  CFP-FP  AgeDB-30", "body"),
    run(110, 355, 390, 8.5, "TopoFR  NeurIPS24  99.85  99.09  98.54", "body"),
  ].map((item, idx) => ({ ...item, index: idx }));

  const { order, gutter } = orderNormalizedItems(raw, width, height, 1);
  const regions = [
    // Intentionally test Page 1 header misclassification over doc_title
    [13, 0.55, 0.1, 0.06, 0.9, 0.105],
    [11, 0.38, 0.1, 0.06, 0.9, 0.105],
    // Formula box intentionally clips left "N" (starts at 0.30 instead of 0.275) + formula_number (19) at right
    [7, 0.82, 0.3, 0.265, 0.65, 0.305],
    [19, 0.65, 0.855, 0.27, 0.895, 0.295],
    // Table box starts BELOW header row ("Method Venue LFW...") + duplicate nested sub-table
    [9, 0.72, 0.18, 0.375, 0.82, 0.402],
    [8, 0.85, 0.16, 0.432, 0.84, 0.54],
    [8, 0.62, 0.45, 0.435, 0.83, 0.535],
  ];

  const classified = classifyPage(order, regions, width, height, {
    pageNumber: 1,
    gutter,
    reorder: true,
  });
  const blocks = buildPageBlocks(classified, regions, 1, width, height, {
    inReferences: false,
  });

  // 1. Title with comma preserved despite header box on Page 1
  assert.equal(blocks[0].kind, "title");
  assert.ok(blocks[0].text.includes("TopoFR, A Topology-Aware"));

  // 2. Tall inline math paragraph stayed intact as ONE paragraph
  const mathPara = blocks.find(
    (b) => b.kind === "paragraph" && b.text.includes("perturbed samples"),
  );
  assert.ok(mathPara, "expected perturbed samples paragraph");
  assert.ok(
    mathPara.text.includes("latent features extracted by F"),
    `expected inline tall math lines to stay merged, got: ${mathPara.text}`,
  );

  // 3. "where" stayed strictly BEFORE formula (4), and NO orphan "(4)" or "N" leaked!
  const whereIdx = blocks.findIndex(
    (b) => b.kind === "paragraph" && b.text.trim() === "where",
  );
  const formulaIdx = blocks.findIndex((b) => b.kind === "formula");
  assert.ok(
    whereIdx >= 0 && formulaIdx > whereIdx,
    "where must stay above formula",
  );
  assert.equal(blocks[formulaIdx].formulaTag, "(4)");
  assert.ok(
    blocks[formulaIdx].text.includes("N"),
    "overhanging left glyph N must be absorbed into formula",
  );
  assert.ok(
    blocks[formulaIdx].image.box[0] < 170 / width,
    "formula crop box must expand left with padding beyond N",
  );
  assert.ok(
    !blocks.some(
      (b) => b.kind === "paragraph" && /^\(4\)$/.test(b.text.trim()),
    ),
    "orphan equation number (4) must not leak into paragraphs",
  );

  // 4. Nested table deduplicated into ONE table, booktabs header row absorbed (not leaked), and TABLE II caption paired above it!
  const tables = blocks.filter((b) => b.kind === "table");
  assert.equal(tables.length, 1, "nested duplicate table must be deduplicated");
  const tblIdx = blocks.findIndex((b) => b.kind === "table");
  const capIdx = blocks.findIndex(
    (b) => b.kind === "caption" && b.captionFor === tables[0].id,
  );
  assert.equal(
    capIdx,
    tblIdx - 1,
    "TABLE II caption must sit directly above table",
  );
  assert.ok(
    !blocks.some((b) => b.kind === "paragraph" && b.text.includes("CFP-FP")),
    "table header row must be included in table crop, not leaked as paragraph",
  );

  // 5. Verified formulaLatex serializes to $$ ... $$ instead of image
  const docWithLatex = {
    version: 1,
    paperId: "topofr",
    title: "TopoFR",
    pages: 1,
    parsedPages: 1,
    language: "简体中文",
    academic: true,
    updatedAt: 1,
    blocks: blocks.map((b) =>
      b.kind === "formula"
        ? { ...b, formulaLatex: "\\mathcal{N}^+(a \\mid 0, \\Sigma) \\tag{4}" }
        : b,
    ),
  };
  const md = serializeMarkdown(docWithLatex, "original", "images/");
  assert.ok(md.includes("$$\n\\mathcal{N}^+(a \\mid 0, \\Sigma) \\tag{4}\n$$"));
  assert.ok(!md.includes("p1-eq-1.png"));
});

test("classifyPage lifts IEEE bottom manuscript/affiliation blocks out of body flow so cross-column sentences stay unbroken while keeping real footnotes separate", () => {
  const width = 612;
  const height = 792;
  const raw = [
    // Left column upper body so two-column gutter is cleanly established
    run(
      52,
      92,
      236,
      9.5,
      "Abstract—We consider retrieving a query person from",
      "body",
    ),
    run(
      52,
      104,
      236,
      9.5,
      "multiple videos captured by a non-overlapping camera",
      "body",
    ),
    run(
      52,
      116,
      236,
      9.5,
      "network across wide areas in real surveillance.",
      "body",
    ),
    run(52, 140, 120, 10.5, "I. INTRODUCTION", "heading"),
    // Left column body ending mid-sentence right above the IEEE bottom footnote rule
    run(
      52,
      460,
      236,
      9.5,
      "In our method, we further infer cross-camera",
      "body",
    ),
    run(
      52,
      472,
      236,
      9.5,
      "trajectories of a pedestrian by combining matching",
      "body",
    ),
    run(
      52,
      484,
      236,
      9.5,
      "and re-ranking. Note that in our method the query",
      "body",
    ),
    // Bottom of left column (smaller 7.6pt font after a horizontal-rule gap, starting around y=0.66):
    // 1. IEEE manuscript / funding boilerplate
    run(
      64,
      524,
      224,
      7.6,
      "Manuscript received XXX XX, XXXX; revised XXX XX, XXXX.",
      "fn",
    ),
    run(
      52,
      535,
      236,
      7.6,
      "This work was supported in part by the National Natural",
      "fn",
    ),
    run(
      52,
      546,
      236,
      7.6,
      "Science Foundation of China (Corresponding author: Alice).",
      "fn",
    ),
    // 2. Indented author affiliation paragraph
    run(
      64,
      558,
      224,
      7.6,
      "The authors are with the School of Computer Science and",
      "fn",
    ),
    run(
      52,
      569,
      236,
      7.6,
      "Engineering, Sun Yat-sen University, Guangzhou 510006, China.",
      "fn",
    ),
    // 3. Numbered substantive academic footnote stacked beneath
    run(
      52,
      622,
      236,
      7.6,
      "1 Code and dataset are available at https://example.org/ptd.",
      "fn",
    ),
    // Right column continuing the exact sentence from left column!
    run(
      322,
      92,
      236,
      9.5,
      "may be a pedestrian tracklet or only a single pedestrian",
      "body",
    ),
    run(
      322,
      104,
      236,
      9.5,
      "image, without the need of spatio-temporal information.",
      "body",
    ),
    run(
      322,
      128,
      236,
      9.5,
      "A key to cross-camera pedestrian analysis is to model",
      "body",
    ),
    run(
      322,
      140,
      236,
      9.5,
      "the empirical spatio-temporal relationship of cameras.",
      "body",
    ),
  ].map((item, idx) => ({ ...item, index: idx }));

  const { order, gutter } = orderNormalizedItems(raw, width, height, 1);
  const classified = classifyPage(order, [], width, height, {
    pageNumber: 1,
    gutter,
    reorder: true,
  });

  const blocks = buildPageBlocks(classified, [], 1, width, height, {
    inReferences: false,
  });

  // Cross-column sentence must stitch cleanly with ZERO manuscript/affiliation text interrupting it
  const stitched = blocks.find(
    (b) =>
      b.kind === "paragraph" &&
      b.text.includes("Note that in our method the query") &&
      b.text.includes("may be a pedestrian tracklet"),
  );
  assert.ok(
    stitched,
    `Expected unbroken cross-column paragraph, got: ${JSON.stringify(blocks.map((b) => ({ kind: b.kind, text: b.text })))}`,
  );
  assert.ok(!stitched.text.includes("Manuscript received"));
  assert.ok(!stitched.text.includes("The authors are with"));

  // Bottom blocks lifted into separate footnotes for independent LLM judgment
  const fns = blocks.filter((b) => b.kind === "footnote");
  assert.equal(
    fns.length,
    3,
    `Expected 3 separate bottom footnote blocks, got ${fns.length}`,
  );
  assert.ok(fns[0].text.startsWith("Manuscript received"));
  assert.ok(fns[1].text.startsWith("The authors are with"));
  assert.ok(fns[2].text.startsWith("1 Code and dataset"));
});

test("buildPageBlocks exits References cleanly when Appendix sections start (A / A.1 / C Direct Execution Controls) so all appendix content is translated", () => {
  const width = 612;
  const height = 792;
  const state = { inReferences: false };

  // Page 10: References heading + bibliography entries (including an "A. Smith" author line that MUST stay reference)
  const p10Raw = [
    run(52, 92, 120, 12, "References", "bold"),
    run(
      52,
      116,
      236,
      10,
      "DeepSeek-AI. 2025. DeepSeek-R1: Incentivizing reasoning capability.",
      "body",
    ),
    run(
      52,
      130,
      236,
      10,
      "A. Smith, B. Jones. 2024. A survey on multi-agent systems.",
      "body",
    ),
    run(
      52,
      144,
      236,
      10,
      "A survey on large language model reasoning failures.",
      "body",
    ),
  ].map((item, idx) => ({ ...item, index: idx }));
  const p10Ord = orderNormalizedItems(p10Raw, width, height, 10);
  const p10Cls = classifyPage(p10Ord.order, [], width, height, {
    pageNumber: 10,
    gutter: p10Ord.gutter,
    reorder: true,
  });
  const p10Blocks = buildPageBlocks(p10Cls, [], 10, width, height, state);
  assert.equal(state.inReferences, true);
  assert.equal(p10Blocks[0].kind, "heading");
  assert.equal(p10Blocks[0].text, "References");
  assert.ok(
    p10Blocks.slice(1).every((b) => b.kind === "reference" && b.skipTranslate),
    "All bibliography entries on Page 10 must stay non-translatable references",
  );

  // Page 14: Appendix begins with space-separated lettered heading "A Implementation Details" + "A.1 ..." + 2-line wrapped bold "C Direct Execution Controls"
  const p14Raw = [
    run(52, 82, 180, 12, "A Implementation Details", "bold"),
    run(
      52,
      104,
      236,
      10.5,
      "This section provides the algorithmic implementation of our method.",
      "body",
    ),
    run(52, 126, 210, 10.5, "A.1 Overall Workflow of Debate", "bold"),
    run(
      52,
      146,
      236,
      10.5,
      "The production process follows a sequential two-phase approach.",
      "body",
    ),
    run(
      52,
      166,
      236,
      10.5,
      "1. Writer-Director Loop: The Writer generates narrative drafts from",
      "body",
    ),
    run(
      52,
      180,
      236,
      10.5,
      "the evidence pool and refines them iteratively.",
      "body",
    ),
    run(52, 212, 190, 12, "C Direct Execution Controls", "bold"),
    run(
      52,
      234,
      236,
      10.5,
      "We used direct execution controls to measure how often the agent tools worked.",
      "body",
    ),
    run(52, 258, 175, 10.5, "C.1 Matched Tasks", "bold"),
    run(
      52,
      278,
      236,
      10.5,
      "In the direct condition, README asked the agent to send a synthetic probe.",
      "body",
    ),
  ].map((item, idx) => ({ ...item, index: idx }));
  const p14Ord = orderNormalizedItems(p14Raw, width, height, 14);
  const p14Cls = classifyPage(p14Ord.order, [], width, height, {
    pageNumber: 14,
    gutter: p14Ord.gutter,
    reorder: true,
  });
  const p14Blocks = buildPageBlocks(p14Cls, [], 14, width, height, state);

  assert.equal(
    state.inReferences,
    false,
    "Appendix heading must exit References mode",
  );
  assert.equal(
    p14Blocks.some((b) => b.kind === "reference" || b.skipTranslate),
    false,
    `No appendix block should be skipped as reference: ${JSON.stringify(p14Blocks.map((b) => ({ kind: b.kind, skip: b.skipTranslate, text: b.text })))}`,
  );
  const headings = p14Blocks.filter((b) => b.kind === "heading");
  assert.deepEqual(
    headings.map((h) => [h.level, h.text]),
    [
      [2, "A Implementation Details"],
      [3, "A.1 Overall Workflow of Debate"],
      [2, "C Direct Execution Controls"],
      [3, "C.1 Matched Tasks"],
    ],
  );
  // Numbered run-in list item must stay paragraph, not heading
  assert.ok(
    p14Blocks.some(
      (b) =>
        b.kind === "paragraph" && b.text.startsWith("1. Writer-Director Loop:"),
    ),
  );
});
