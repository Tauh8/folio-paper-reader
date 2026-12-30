import assert from "node:assert/strict";
import test from "node:test";
import {
  formatUrlHint,
  normalizeExternalUrl,
} from "../app/desk/openExternal.ts";
import {
  splitTokensWithHighlight,
  tokenizeInlineRich,
} from "../app/desk/inlineRich.ts";
import {
  attachPdfLinksToBlockText,
  buildMarkdownTargetIndex,
  formatInternalHref,
  parseInternalHref,
  stripInternalLinksForExport,
  tokenizeCrossReferences,
} from "../app/desk/markdownLinks.ts";
import { serializeMarkdown } from "../app/desk/pdfMarkdown.ts";
import { extractPageLinks, resolvePdfDest } from "../app/desk/pdfLinks.ts";

test("openExternal validates http/https/www/mailto and blocks unsafe schemes", () => {
  assert.equal(
    normalizeExternalUrl("https://arxiv.org/abs/2601.01685"),
    "https://arxiv.org/abs/2601.01685",
  );
  assert.equal(
    normalizeExternalUrl("http://example.org/test"),
    "http://example.org/test",
  );
  assert.equal(
    normalizeExternalUrl("www.github.com/folio/reader"),
    "https://www.github.com/folio/reader",
  );
  assert.equal(
    normalizeExternalUrl("mailto:author@university.edu"),
    "mailto:author@university.edu",
  );
  assert.equal(normalizeExternalUrl("javascript:alert(1)"), null);
  assert.equal(normalizeExternalUrl("file:///etc/passwd"), null);
  assert.equal(normalizeExternalUrl("data:text/html,<script>1</script>"), null);
  assert.equal(normalizeExternalUrl("mailto:"), null);
  assert.equal(normalizeExternalUrl("mailto:not-an-email"), null);

  assert.equal(
    formatUrlHint("https://github.com/yuanc3/Pose2ID"),
    "github.com/yuanc3/Pose2ID",
  );
  assert.equal(
    formatUrlHint("mailto:author@university.edu"),
    "author@university.edu",
  );
});

test("inlineRich parses Markdown links, internal jump anchors, bare URLs, arXiv, DOI, and emails without tearing on highlight", () => {
  const text =
    "详见 [官方代码](https://github.com/folio/demo)、[推导证明](#folio-dest-p5-y320)、https://example.org/wiki_(v2)，arXiv:2601.01685v2，doi:10.1145/123456.789，联系 author@uni.edu。";
  const tokens = tokenizeInlineRich(text);
  const links = tokens.filter((t) => t.kind === "link");
  assert.equal(links.length, 6);

  assert.equal(links[0].label, "官方代码");
  assert.equal(links[0].href, "https://github.com/folio/demo");
  assert.equal(links[0].internal, undefined);

  assert.equal(links[1].label, "推导证明");
  assert.equal(links[1].href, "#folio-dest-p5-y320");
  assert.deepEqual(links[1].internal, { page: 5, y: 0.32 });

  assert.equal(links[2].href, "https://example.org/wiki_(v2)");
  assert.equal(links[3].label, "arXiv:2601.01685v2");
  assert.equal(links[3].href, "https://arxiv.org/abs/2601.01685v2");
  assert.equal(links[4].label, "doi:10.1145/123456.789");
  assert.equal(links[4].href, "https://doi.org/10.1145/123456.789");
  assert.equal(links[5].href, "mailto:author@uni.edu");

  // Slicing a highlight into the middle of a Markdown link snaps cleanly around the whole link
  const midStart = text.indexOf("代码");
  const midEnd = text.indexOf("folio/demo") + 4;
  const split = splitTokensWithHighlight(text, [midStart, midEnd]);
  assert.equal(split.hit.length, 1);
  assert.equal(split.hit[0].kind, "link");
  assert.equal(split.hit[0].href, "https://github.com/folio/demo");
});

test("internal href formatting, parsing, and Markdown export stripping work cleanly", () => {
  const href = formatInternalHref(7, 0.425);
  assert.equal(href, "#folio-dest-p7-y425");
  assert.deepEqual(parseInternalHref(href), { page: 7, y: 0.425 });
  assert.deepEqual(parseInternalHref("#page-3"), { page: 3 });
  assert.equal(parseInternalHref("#unknown"), null);

  const md =
    "See [Theorem 2](#folio-dest-p4-y120) and [GitHub](https://github.com/folio/app).";
  assert.equal(
    stripInternalLinksForExport(md),
    "See Theorem 2 and [GitHub](https://github.com/folio/app).",
  );

  const exported = serializeMarkdown(
    {
      version: 2,
      paperId: "p1",
      title: "Demo",
      pages: 2,
      createdAt: 0,
      updatedAt: 0,
      blocks: [
        {
          id: "b1",
          kind: "paragraph",
          page: 1,
          y: 0.2,
          text: md,
          translation:
            "参见 [定理 2](#folio-dest-p4-y120) 与 [代码库](https://github.com/folio/app)。",
        },
      ],
    },
    "translated",
  );
  assert.ok(
    exported.includes(
      "参见 定理 2 与 [代码库](https://github.com/folio/app)。",
    ),
  );
  assert.ok(!exported.includes("#folio-dest-"));
});

test("attachPdfLinksToBlockText embeds external & non-standard internal links while keeping standard citations clean", () => {
  const mk = (str, x, y, w, h) => ({
    item: { str },
    x,
    y,
    w,
    h,
    right: x + w,
    top: y - h,
  });
  const items = [
    mk("See", 100, 500, 20, 10),
    mk("our", 125, 500, 18, 10),
    mk("code", 146, 500, 24, 10),
    mk("and", 174, 500, 18, 10),
    mk("Theorem", 196, 500, 42, 10),
    mk("1", 241, 500, 8, 10),
    mk("in", 254, 500, 10, 10),
    mk("[15].", 268, 500, 20, 10),
  ];
  const pageLinks = [
    {
      id: "l1",
      page: 1,
      rect: [120 / 600, 488 / 800, 174 / 600, 504 / 800],
      target: { kind: "external", url: "https://example.org/repo" },
    },
    {
      id: "l2",
      page: 1,
      rect: [194 / 600, 488 / 800, 252 / 600, 504 / 800],
      target: { kind: "internal", page: 4, y: 0.25 },
    },
    {
      id: "l3",
      page: 1,
      rect: [266 / 600, 488 / 800, 290 / 600, 504 / 800],
      target: { kind: "internal", page: 9, y: 0.6 },
    },
  ];
  const res = attachPdfLinksToBlockText(
    "See our code and Theorem 1 in [15].",
    items,
    pageLinks,
    600,
    800,
  );
  assert.equal(
    res.text,
    "See [our code](https://example.org/repo) and [Theorem 1](#folio-dest-p4-y250) in [15].",
  );
  assert.equal(res.links?.length, 3);
  assert.equal(res.links?.[2].page, 9);
});

test("attachPdfLinksToBlockText slices exact anchor phrases inside a single long PDF text run without swallowing adjacent bare URLs", () => {
  const lineText =
    "We provide the detailed proof and arXiv:2601.01685v2 reference.";
  const items = [
    {
      item: { str: lineText },
      x: 48,
      y: 200,
      w: 310,
      h: 12,
      right: 358,
      top: 188,
    },
  ];
  const pageLinks = [
    {
      id: "sub-int",
      page: 1,
      rect: [120 / 600, 186 / 780, 198 / 600, 204 / 780],
      target: { kind: "internal", page: 3, y: 0.08 },
    },
  ];
  const res = attachPdfLinksToBlockText(lineText, items, pageLinks, 600, 780);
  assert.ok(
    res.text.includes("[detailed proof](#folio-dest-p3-y80)"),
    `Expected sliced phrase link, got: ${res.text}`,
  );
  assert.ok(
    res.text.includes("and arXiv:2601.01685v2 reference."),
    `Adjacent arXiv link must remain outside the internal link label, got: ${res.text}`,
  );
});

test("buildMarkdownTargetIndex and tokenizeCrossReferences resolve citations, figures, tables, sections, Roman numerals, appendices, and equations", () => {
  const blocks = [
    {
      id: "h1",
      kind: "heading",
      level: 2,
      page: 1,
      y: 0.15,
      text: "I. Introduction",
      translation: "I. 引言",
    },
    {
      id: "h2",
      kind: "heading",
      level: 2,
      page: 2,
      y: 0.2,
      text: "3.1 Feature Centralization",
      translation: "3.1 特征中心化",
    },
    {
      id: "h3",
      kind: "heading",
      level: 2,
      page: 8,
      y: 0.1,
      text: "Appendix C.1 Matched Tasks",
      translation: "附录 C.1 匹配任务",
    },
    { id: "fig2", kind: "figure", page: 2, y: 0.35, text: "Figure 2" },
    {
      id: "cap-fig2",
      kind: "caption",
      captionFor: "fig2",
      page: 2,
      y: 0.55,
      text: "Figure 2. Architecture overview.",
      translation: "图 2. 系统架构总览。",
    },
    { id: "tab1", kind: "table", page: 4, y: 0.22, text: "Table 1" },
    {
      id: "cap-tab1",
      kind: "caption",
      captionFor: "tab1",
      page: 4,
      y: 0.18,
      text: "Table 1. Ablation results.",
      translation: "表 1. 消融实验结果。",
    },
    {
      id: "eq4",
      kind: "formula",
      page: 3,
      y: 0.48,
      text: "a + b = c (4)",
      formulaTag: "(4)",
      formulaLatex: "a+b=c \\tag{4}",
    },
    {
      id: "ref2",
      kind: "reference",
      page: 9,
      y: 0.12,
      text: "[2] He et al. ResNet. CVPR 2016.",
    },
    {
      id: "ref15",
      kind: "reference",
      page: 9,
      y: 0.3,
      text: "[15] Vaswani et al. Attention Is All You Need. NeurIPS 2017.",
    },
  ];

  const index = buildMarkdownTargetIndex(blocks);
  assert.equal(index.references.get("2")?.blockId, "ref2");
  assert.equal(index.references.get("15")?.blockId, "ref15");
  assert.equal(index.figures.get("2")?.blockId, "fig2");
  assert.equal(index.tables.get("1")?.blockId, "tab1");
  assert.equal(index.sections.get("1")?.blockId, "h1");
  assert.equal(index.sections.get("i")?.blockId, "h1");
  assert.equal(index.sections.get("3.1")?.blockId, "h2");
  assert.equal(index.sections.get("c.1")?.blockId, "h3");
  assert.equal(index.equations.get("4")?.blockId, "eq4");

  const segs = tokenizeCrossReferences(
    "结合 [2, 15]，如图 2、Figure 2、表 1、Table 1、第 1 节、Section 3.1、Sec. 3.1、附录 C.1、Equation (4) 和式 (4) 所示。",
    index,
  );
  const refs = segs.filter((s) => s.kind === "ref");
  assert.deepEqual(
    refs.map((r) => [r.value, r.target?.blockId]),
    [
      ["2", "ref2"],
      ["15", "ref15"],
      ["图 2", "fig2"],
      ["Figure 2", "fig2"],
      ["表 1", "tab1"],
      ["Table 1", "tab1"],
      ["第 1 节", "h1"],
      ["Section 3.1", "h2"],
      ["Sec. 3.1", "h2"],
      ["附录 C.1", "h3"],
      ["Equation (4)", "eq4"],
      ["式 (4)", "eq4"],
    ],
  );

  // Must NOT falsely match lowercase prose after "Section" / "Appendix"
  const falseCheck = tokenizeCrossReferences(
    "Section methods and Appendix proofs explain this.",
    index,
  );
  assert.equal(
    falseCheck.filter((s) => s.kind === "ref").length,
    0,
    "lowercase words after Section/Appendix must not match single-letter section IDs",
  );
});

test("pdfLinks resolves named destinations, explicit XYZ arrays, and extracts quadPoints/rect links cleanly", async () => {
  const page2Ref = { num: 22, gen: 0 };
  const fakeDoc = {
    numPages: 3,
    async getDestination(name) {
      if (name === "sec2") return [page2Ref, { name: "XYZ" }, 0, 600, null];
      return null;
    },
    async getPageIndex(ref) {
      if (ref === page2Ref) return 1; // 0-based page index -> page 2
      throw new Error("unknown ref");
    },
    async getPage(pageNum) {
      return {
        pageNumber: pageNum,
        getViewport({ scale }) {
          const w = 600 * scale;
          const h = 800 * scale;
          return {
            width: w,
            height: h,
            convertToViewportPoint(x, y) {
              return [x * scale, h - y * scale];
            },
            convertToViewportRectangle([x1, y1, x2, y2]) {
              return [x1 * scale, h - y2 * scale, x2 * scale, h - y1 * scale];
            },
          };
        },
        async getAnnotations() {
          return [
            {
              id: "ext-1",
              subtype: "Link",
              url: "https://example.org/paper",
              rect: [100, 700, 260, 720],
            },
            {
              id: "bad-1",
              subtype: "Link",
              unsafeUrl: "javascript:alert(1)",
              rect: [100, 660, 260, 680],
            },
            {
              id: "int-1",
              subtype: "Link",
              dest: "sec2",
              quadPoints: [100, 620, 200, 620, 100, 600, 200, 600],
            },
            {
              id: "act-1",
              subtype: "Link",
              action: "NextPage",
              rect: [400, 50, 480, 70],
            },
          ];
        },
      };
    },
  };

  const resolved = await resolvePdfDest(fakeDoc, "sec2");
  assert.deepEqual(resolved, { page: 2, y: 0.2375 });

  const page1 = await fakeDoc.getPage(1);
  const links = await extractPageLinks(fakeDoc, page1);
  assert.equal(links.length, 3, "unsafe javascript: link must be filtered out");
  assert.deepEqual(links[0].target, {
    kind: "external",
    url: "https://example.org/paper",
  });
  assert.deepEqual(links[1].target, {
    kind: "internal",
    page: 2,
    y: 0.2375,
  });
  assert.deepEqual(links[2].target, {
    kind: "action",
    action: "NextPage",
  });
});
