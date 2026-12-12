import assert from "node:assert/strict";
import test from "node:test";
import { bodyOrder, marginLineNumbers } from "../app/desk/bodyLayout.ts";
import { needsTextLayer, recognizedItems } from "../app/desk/ocrText.ts";
import {
  detectRunningEdges,
  normalizeEdgeSignature,
  orderNormalizedItems,
  placeTextItems,
} from "../app/desk/readingOrder.ts";

test("mixed fonts across a detected caption stay outside the body selection", () => {
  const run = (line, x, y, str, fontName, h = 9) => ({
    col: 2,
    line,
    x,
    y,
    w: 45,
    h,
    item: { str, fontName },
  });
  const before = run(1, 310, 130, "Previous paragraph.", "regular", 10);
  const after = run(5, 310, 222, "The paragraph resumes.", "regular", 10);
  const items = [
    before,
    run(2, 310, 166, "Figure 2.", "regular"),
    run(2, 357, 166, "Comparison of methods", "bold"),
    run(3, 310, 177, "and results.", "bold"),
    run(3, 357, 177, "Details continue.", "regular"),
    run(4, 310, 188, "Last caption line.", "regular"),
    after,
  ];
  const caption = [6, 0.83, 0.5, 0.32, 0.95, 0.386];
  assert.deepEqual(bodyOrder(items, [caption], 600, 500), [
    { ...before, prefix: "" },
    { ...after, prefix: "\n" },
  ]);
});

test("excludes ACL-style left and right margin line numbers without disturbing body prose or captions", () => {
  const mk = (col, line, x, y, w, str, h = 9.5, fontName = "body") => ({
    col,
    line,
    x,
    y,
    w,
    h,
    item: { str, fontName },
  });
  const prose = [
    mk(1, 1, 88, 253, 185, "Long-term memory helps LLM agents per-"),
    mk(1, 2, 88, 265, 184, "sonalize across sessions, yet existing memory"),
    mk(1, 3, 88, 277, 185, "frameworks routinely store private informa-"),
    mk(1, 4, 88, 289, 184, "tion that users never agreed to keep."),
    mk(2, 10, 306, 253, 218, "In the right column, body prose continues"),
    mk(2, 11, 306, 265, 218, "cleanly alongside right-margin line numbers"),
    mk(2, 12, 306, 277, 218, "which must also be excluded from selection."),
  ];
  const leftNums = [
    mk(1, 1, 12.2, 253, 13.3, "002", 8, "lineno"),
    mk(1, 2, 12.2, 265, 13.3, "003", 8, "lineno"),
    mk(1, 3, 12.2, 277, 13.3, "004", 8, "lineno"),
    mk(1, 4, 12.2, 289, 13.3, "005", 8, "lineno"),
  ];
  const rightNums = [
    mk(2, 10, 566.4, 253, 13.3, "043", 8, "lineno"),
    mk(2, 11, 566.4, 265, 13.3, "044", 8, "lineno"),
    mk(2, 12, 566.4, 277, 13.3, "045", 8, "lineno"),
  ];
  const captionRow = [
    mk(1, 6, 12.2, 330, 13.3, "006", 8, "lineno"),
    mk(1, 6, 88, 330, 185, "Figure 1: Privacy leak example.", 8.5, "caption"),
  ];
  const items = [...leftNums, ...prose, ...rightNums, ...captionRow];
  const out = bodyOrder(items, [], 595.3, 841.9);
  assert.deepEqual(
    out.map((a) => a.item.str),
    prose.map((a) => a.item.str),
  );
});

test("excludes right-aligned unpadded and modulo-5 margin line numbers across figure gaps", () => {
  const mk = (line, x, y, w, str, h = 9) => ({
    col: 0,
    line,
    x,
    y,
    w,
    h,
    item: { str, fontName: "f1" },
  });
  const body = [
    mk(
      1,
      110,
      100,
      390,
      "First paragraph line in a single-column NeurIPS draft.",
    ),
    mk(
      2,
      110,
      114,
      390,
      "Second paragraph line continues with standard prose.",
    ),
    mk(
      3,
      110,
      128,
      390,
      "Third line before an inline figure interrupts numbering.",
    ),
    mk(
      4,
      110,
      340,
      390,
      "Fourth prose line resuming after the tall figure block.",
    ),
    mk(5, 110, 354, 390, "Fifth prose line near the bottom of the page."),
  ];
  // Right-aligned at x + w = 82 (gap of 28pt from bodyLeft=110), with a figure gap 10 -> 26
  const unpadded = [
    mk(1, 78, 100, 4, "8", 8),
    mk(2, 78, 114, 4, "9", 8),
    mk(3, 74, 128, 8, "10", 8),
    mk(4, 74, 340, 8, "26", 8),
    mk(5, 74, 354, 8, "27", 8),
  ];
  const removed = marginLineNumbers([...unpadded, ...body], 612);
  assert.equal(removed.size, unpadded.length);

  const mod5 = [
    mk(1, 78, 100, 4, "5", 8),
    mk(2, 74, 170, 8, "10", 8),
    mk(3, 74, 240, 8, "15", 8),
    mk(4, 74, 310, 8, "20", 8),
  ];
  const removedMod5 = marginLineNumbers([...mod5, ...body], 612);
  assert.equal(removedMod5.size, mod5.length);
});

test("keeps in-body numeric table columns and chart axes intact", () => {
  const mk = (line, x, y, w, str, h = 9) => ({
    col: 0,
    line,
    x,
    y,
    w,
    h,
    item: { str, fontName: "f1" },
  });
  const body = [
    mk(
      1,
      72,
      100,
      450,
      "Table 1 summarizes model accuracy across five benchmark splits.",
    ),
    mk(
      2,
      72,
      114,
      450,
      "Each row reports the index and percentage score inside the table.",
    ),
  ];
  // Numbers inside body bounds [72, 522] must never be treated as margin line numbers
  const tableCol = [
    mk(3, 90, 150, 8, "1", 8),
    mk(4, 90, 164, 8, "2", 8),
    mk(5, 90, 178, 8, "3", 8),
    mk(6, 90, 192, 8, "4", 8),
  ];
  const axisTicks = [
    mk(7, 320, 480, 12, "100", 7.5),
    mk(8, 324, 505, 8, "80", 7.5),
    mk(9, 324, 530, 8, "60", 7.5),
    mk(10, 324, 555, 8, "40", 7.5),
  ];
  const removed = marginLineNumbers([...body, ...tableCol, ...axisTicks], 595);
  assert.equal(removed.size, 0);
});

test("rotated vertical arXiv margin stamp never shatters two-column reading order", () => {
  // Simulate ACORN page 1: 612x792 viewport with standard PDF-to-viewport Y-flip
  const viewport = {
    width: 612,
    height: 792,
    transform: [1, 0, 0, -1, 0, 792],
  };
  const hItem = (str, x, y, width, h = 9, fontName = "body") => ({
    str,
    width,
    height: h,
    fontName,
    transform: [h, 0, 0, h, x, 792 - y],
  });
  // 90-degree CCW vertical banner at left margin x=22, vertical advance 334pt
  const arxivStamp = {
    str: "arXiv:2403.04871v1  [cs.IR]  7 Mar 2024",
    width: 334,
    height: 14,
    fontName: "stamp",
    transform: [0, 14, -14, 0, 22, 220],
  };

  const raw = [
    hItem("ACORN: Performant Hybrid Search", 140, 80, 320, 14, "title"),
    hItem("ABSTRACT", 54, 160, 62, 10, "bold"),
    hItem(
      "Applications increasingly leverage mixed-modality data and",
      54,
      174,
      232,
    ),
    hItem(
      "jointly search over vector data and structured attributes.",
      54,
      186,
      232,
    ),
    hItem("CCS CONCEPTS", 54, 480, 80, 10, "bold"),
    hItem("Information systems -> Information retrieval.", 54, 494, 220),
    hItem("KEYWORDS", 54, 530, 62, 10, "bold"),
    hItem("Vector Search, Approximate Nearest Neighbor Search", 54, 544, 228),
    hItem("1 INTRODUCTION", 54, 580, 105, 10, "bold"),
    hItem(
      "Due to the representation strength of modern deep models,",
      54,
      594,
      232,
    ),
    // Right column lines spanning top to bottom
    hItem(
      "predicate filtering. For example, customers on a site can",
      318,
      160,
      236,
    ),
    hItem(
      "search for items similar to a reference image while filter-",
      318,
      174,
      236,
    ),
    hItem(
      "ing on price or structured metadata attributes efficiently.",
      318,
      186,
      236,
    ),
    hItem(
      "To leverage diverse data modalities, applications need data",
      318,
      480,
      236,
    ),
    hItem(
      "management systems supporting hybrid search queries with",
      318,
      494,
      236,
    ),
    hItem(
      "expressive predicates across arbitrary workload patterns.",
      318,
      530,
      236,
    ),
    hItem(
      "Unfortunately, existing systems fall short of these goals.",
      318,
      580,
      236,
    ),
    arxivStamp,
  ];

  const placed = placeTextItems(raw, viewport);
  const stamp = placed.find((a) => a.item.str.includes("arXiv:"));
  assert.ok(stamp, "arXiv stamp should be placed");
  assert.equal(stamp.rotated, true);
  assert.equal(stamp.rotatedMargin, true);
  assert.ok(
    stamp.w < 30,
    `rotated stamp width should be ~14pt, got ${stamp.w}`,
  );

  const { order, columns } = orderNormalizedItems(placed, 612, 792, 1);
  assert.equal(columns, true);

  const body = bodyOrder(order, [], 612, 792, {
    pageNumber: 1,
    reorder: true,
  });
  const texts = body.map((a) => a.item.str);
  assert.equal(
    texts.some((t) => t.includes("arXiv:")),
    false,
    "rotated arXiv margin stamp must be excluded from body selection",
  );
  // Every left-column section (ABSTRACT -> CCS -> KEYWORDS -> 1 INTRODUCTION)
  // must precede the first right-column line!
  const idxIntro = texts.findIndex((t) => t.includes("1 INTRODUCTION"));
  const idxRight = texts.findIndex((t) => t.startsWith("predicate filtering"));
  assert.ok(
    idxIntro > 0 && idxRight > idxIntro,
    "Col 1 must finish before Col 2 starts",
  );
});

test("keeps contiguous words and section headings in one atomic column segment", () => {
  const mk = (str, x, y, w, h = 10) => ({
    item: { str, fontName: "body" },
    index: 0,
    x,
    y,
    w,
    h,
    col: 0,
    line: 0,
    prefix: "",
  });
  const items = [
    // Left column
    mk("First line of left column prose content here.", 54, 100, 230),
    mk("Second line of left column prose content here.", 54, 114, 230),
    mk("Third line of left column prose content here.", 54, 128, 230),
    mk("Fourth line of left column prose content here.", 54, 142, 230),
    // Right column with separated section number "2" + "Related Work"
    mk("First line of right column prose content here.", 318, 100, 230),
    mk("Second line of right column prose content here.", 318, 114, 230),
    mk("2", 318, 128, 6),
    mk("Related Work", 332, 128, 70),
    mk("Fourth line of right column prose content here.", 318, 142, 230),
  ];
  const { order, columns } = orderNormalizedItems(items, 612, 792, 2);
  assert.equal(columns, true);
  const num = order.find((a) => a.item.str === "2");
  const head = order.find((a) => a.item.str === "Related Work");
  assert.ok(num && head);
  assert.equal(num.col, 2);
  assert.equal(head.col, 2);
  assert.equal(num.line, head.line);
});

test("protects body prose from low-confidence chart/image boxes and oversized footnotes", () => {
  const mk = (line, x, y, w, str, h = 9.5, fontName = "body") => ({
    col: 1,
    line,
    x,
    y,
    w,
    h,
    item: { str, fontName },
  });
  const prose1 = mk(
    1,
    54,
    200,
    240,
    "ACORN builds on Hierarchical Navigable Small Worlds for hybrid search.",
  );
  const prose2 = mk(
    2,
    54,
    214,
    240,
    "Our predicate-agnostic algorithm improves throughput across datasets.",
  );
  const proseBottom = mk(
    3,
    54,
    690,
    240,
    "This final body paragraph line sits right above the footnote separator.",
  );
  const footnote = mk(
    4,
    54,
    720,
    200,
    "1Code available at github.com/example/acorn.",
    7.5,
    "foot",
  );
  const regions = [
    // Low-confidence chart box (score 0.52 < 0.65) over prose1
    [18, 0.52, 0.05, 0.22, 0.5, 0.28],
    // Higher-confidence chart box (score 0.72) overlapping strong text box (0.86) over prose2
    [18, 0.72, 0.05, 0.25, 0.5, 0.3],
    [2, 0.86, 0.05, 0.24, 0.5, 0.31],
    // Slightly oversized footnote box reaching up to proseBottom (y=690 -> 0.87)
    [12, 0.78, 0.05, 0.85, 0.5, 0.94],
  ];
  const out = bodyOrder(
    [prose1, prose2, proseBottom, footnote],
    regions,
    612,
    792,
  );
  assert.deepEqual(
    out.map((a) => a.item.str),
    [prose1.item.str, prose2.item.str, proseBottom.item.str],
  );
});

test("strips repeating running headers/footers and reorders cleanly after deleting wide graphic labels", () => {
  const mk = (x, y, w, str, h = 9.5, fontName = "body") => ({
    item: { str, fontName },
    index: 0,
    x,
    y,
    w,
    h,
    col: 0,
    line: 0,
    prefix: "",
  });
  const header = mk(
    140,
    42,
    330,
    "ACORN: Search Over Vector Embeddings and Structured Data",
    8,
    "hdr",
  );
  const footer = mk(298, 755, 14, "3", 8, "hdr");
  const figWideLabel = mk(
    180,
    260,
    260,
    "Query Latency vs Recall Across Benchmarks",
    8,
    "fig",
  );
  const col1 = [
    mk(54, 120, 230, "Left column paragraph before the wide figure area."),
    mk(54, 134, 230, "Left column second line before the wide figure."),
    mk(54, 148, 230, "Left column third line before the wide figure."),
    mk(54, 340, 230, "Left column resumes cleanly after the figure."),
    mk(54, 354, 230, "Left column continues smoothly to bottom edge."),
  ];
  const col2 = [
    mk(318, 120, 230, "Right column paragraph starts at top of page."),
    mk(318, 134, 230, "Right column second line at top of page."),
    mk(318, 148, 230, "Right column third line at top of page."),
    mk(318, 340, 230, "Right column resumes below the figure area."),
    mk(318, 354, 230, "Right column finishes at bottom of page."),
  ];

  // Initial layout includes the wide figure label spanning the gutter at y=260
  const initial = orderNormalizedItems(
    [header, ...col1, figWideLabel, ...col2, footer],
    612,
    792,
    3,
  );
  const imageRegion = [1, 0.91, 0.22, 0.28, 0.78, 0.36];
  const runningEdges = {
    headers: new Set([normalizeEdgeSignature(header.item.str)]),
    footers: new Set(),
  };

  const cached = structuredClone(initial.order);
  const clean = bodyOrder(initial.order, [imageRegion], 612, 792, {
    pageNumber: 3,
    runningEdges,
    reorder: true,
  });
  assert.deepEqual(
    initial.order,
    cached,
    "zoom must reuse the original layout",
  );
  assert.deepEqual(
    bodyOrder(initial.order, [imageRegion], 612, 792, {
      pageNumber: 3,
      runningEdges,
      reorder: true,
    }),
    clean,
  );
  const texts = clean.map((a) => a.item.str);
  assert.equal(
    texts.includes(header.item.str),
    false,
    "running header must be removed",
  );
  assert.equal(
    texts.includes(footer.item.str),
    false,
    "page number footer must be removed",
  );
  assert.equal(
    texts.includes(figWideLabel.item.str),
    false,
    "figure label must be removed",
  );
  // Because reorder: true ran after removing the wide figure label, ALL of col1 precedes ALL of col2!
  assert.deepEqual(texts, [
    ...col1.map((a) => a.item.str),
    ...col2.map((a) => a.item.str),
  ]);
});

test("page-number-only scans need OCR but selectable captions and text do not", () => {
  assert.equal(needsTextLayer([]), true);
  assert.equal(needsTextLayer([{ str: " 3498 " }, { str: "" }]), true);
  assert.equal(needsTextLayer([{ str: "3" }, { str: "Introduction" }]), false);
  assert.equal(needsTextLayer([{ str: "表 1" }]), false);
});

test("OCR coordinates round trip through a rotated, cropped PDF viewport", () => {
  const viewport = {
    width: 600,
    height: 800,
    transform: [0, 1, 1, 0, -15, -10],
    convertToPdfPoint: (x, y) => [y + 10, x + 15],
  };
  const items = recognizedItems(
    [["A scanned line", 0.1, 0.25, 0.4, 0.27]],
    viewport,
  );
  const [line] = placeTextItems(items, viewport);
  assert.equal(line.rotated, false);
  assert.equal(line.x, 60);
  assert.ok(Math.abs(line.w - 180) < 1e-6);
  assert.ok(Math.abs(line.y - 0.83 * line.h - 200) < 1e-6);
});

test("keeps a last-page reference mistaken for a header below the margin", () => {
  const items = [
    {
      x: 54,
      y: 94,
      w: 230,
      h: 8,
      col: 0,
      line: 0,
      item: { str: "[50] A. Researcher. A short reference." },
    },
    { x: 290, y: 760, w: 22, h: 9, col: 0, line: 1, item: { str: "1585" } },
  ];
  const result = bodyOrder(
    items,
    [[13, 0.69, 0.08, 0.109, 0.48, 0.129]],
    612,
    792,
  );
  assert.deepEqual(
    result.map((a) => a.item.str),
    [items[0].item.str],
  );
});

test("repeated edge signatures count distinct pages and ignore variable digits", async () => {
  const doc = {
    numPages: 4,
    async getPage(n) {
      const item = (str, y) => ({
        str,
        width: 145,
        height: 10,
        transform: [10, 0, 0, 10, 52, 792 - y],
      });
      return {
        getViewport: () => ({
          width: 612,
          height: 792,
          transform: [1, 0, 0, -1, 0, 792],
        }),
        getTextContent: async () => ({
          items: [
            item((n % 2 ? "Journal" : "Authors") + " " + n, 38),
            item("Body text repeated in every paragraph", 100),
            ...(n === 1
              ? [item("Single page", 54), item("Single page", 68)]
              : []),
            item("Page " + n + " of 4", 752),
          ],
        }),
      };
    },
  };
  const edges = await detectRunningEdges(doc);
  assert.deepEqual(edges.headers, new Set(["journal #", "authors #"]));
  assert.deepEqual(edges.footers, new Set(["page # of #"]));
});

test("disconnected OCR labels do not count as a line of prose inside a chart", () => {
  const span = (x, w, str, line = 0) => ({
    x,
    w,
    y: line === 0 ? 120 : 270,
    h: 10,
    col: 1,
    line,
    item: { str, fontName: "FolioOCR" },
  });
  const text =
    "This paragraph contains the actual discussion below the diagram.";
  const items = [
    span(54, 50, "Vector Input"),
    span(133, 78, "Query Rewriting"),
    span(240, 48, "Global Index"),
    span(54, 234, text, 1),
  ];
  const out = bodyOrder(items, [[1, 0.82, 0.08, 0.1, 0.49, 0.29]], 612, 792, {
    recognized: true,
  });
  assert.deepEqual(
    out.map((x) => x.item.str),
    [text],
  );
});

test("a faint scanned table needs supporting caption evidence", () => {
  const cells = [
    {
      x: 66,
      y: 110,
      w: 87,
      h: 9,
      col: 1,
      line: 3,
      item: { str: "Symbol   Meaning", fontName: "FolioOCR" },
    },
  ];
  const table = [8, 0.46, 0.1, 0.11, 0.9, 0.24];
  const title = [9, 0.39, 0.1, 0.095, 0.9, 0.108];
  assert.equal(
    bodyOrder(cells, [table], 612, 792, { recognized: true }).length,
    1,
  );
  assert.equal(
    bodyOrder(cells, [table, title], 612, 792, { recognized: true }).length,
    0,
  );
});

test("short vertical axis labels stay out of horizontal prose but rotated pages still work", () => {
  const axis = {
    x: 110,
    y: 215,
    w: 9,
    h: 9,
    col: 0,
    line: 2,
    rotated: true,
    item: { str: "Throughput" },
  };
  const body = {
    x: 54,
    y: 170,
    w: 232,
    h: 10,
    col: 1,
    line: 1,
    item: { str: "The measurements span three different workloads." },
  };
  assert.deepEqual(
    bodyOrder([body, axis], [], 612, 792).map((a) => a.item.str),
    [body.item.str],
  );
  assert.deepEqual(
    bodyOrder([axis], [], 612, 792).map((a) => a.item.str),
    [axis.item.str],
  );
});

test("excludes subfigure panel captions directly above a Figure caption without dropping prose", () => {
  const mk = (line, x, y, w, str, h = 9, fontName = "body") => ({
    col: 1,
    line,
    x,
    y,
    w,
    h,
    item: { str, fontName },
  });
  const subA = mk(1, 70, 210, 78, "(a) SIFT1M Dataset", 8.5, "bold");
  const subB = mk(1, 170, 210, 74, "(b) Paper Dataset", 8.5, "bold");
  const caption = mk(
    2,
    60,
    224,
    210,
    "Figure 7: Recall@10 vs QPS on SIFT1M and Paper",
    8.5,
    "bold",
  );
  const prose1 = mk(
    3,
    54,
    248,
    232,
    "ACORN approximates the oracle partition method across all datasets.",
    9.5,
    "body",
  );
  const proseEnum = mk(
    4,
    54,
    262,
    232,
    "(a) High selectivity workloads benefit substantially from pruning.",
    9.5,
    "body",
  );
  const out = bodyOrder([subA, subB, caption, prose1, proseEnum], [], 612, 792);
  assert.deepEqual(
    out.map((a) => a.item.str),
    [prose1.item.str, proseEnum.item.str],
  );
  // Also holds when a graphic region already covers the Figure caption line itself.
  const overlappingChart = [1, 0.9, 0.08, 0.27, 0.48, 0.3];
  const outWithRegion = bodyOrder(
    [subA, subB, caption, prose1, proseEnum],
    [overlappingChart],
    612,
    792,
  );
  assert.deepEqual(
    outWithRegion.map((a) => a.item.str),
    [prose1.item.str, proseEnum.item.str],
  );
});
