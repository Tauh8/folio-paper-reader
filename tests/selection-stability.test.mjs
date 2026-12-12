import assert from "node:assert/strict";
import test from "node:test";
import { bodyOrder, detailOrder } from "../app/desk/bodyLayout.ts";
import {
  assignPrefixes,
  placeTextItems,
  orderNormalizedItems,
} from "../app/desk/readingOrder.ts";
import {
  highlightBox,
  highlightViewBox,
  nearestSpan,
  printedRect,
  selectedPieces,
  spanCarets,
} from "../app/desk/selectionGeometry.ts";
import { cleanText } from "../app/desk/pdfText.ts";
import { pageLabel } from "../app/desk/marks.ts";
import { visibleFormText } from "../app/desk/formClips.ts";
import { glyphPositions } from "../app/desk/glyphPositions.ts";

test("page labels cover the actual pages in a selection or saved note", () => {
  const label = (...pages) =>
    pageLabel(
      pages.map((page) => ({ page })),
      9,
    );
  assert.equal(label(), "第 9 页");
  assert.equal(label(7, 7), "第 7 页");
  assert.equal(label(2, 1), "第 1–2 页");
  assert.equal(label(5, 8, 2, 4, 2, 3, 10, 9), "第 2–5、8–10 页");
  assert.equal(label(1, 4), "第 1、4 页");
});

test("highlight painting keeps small glyphs above a WebKit SVG unit without changing stored coordinates", () => {
  const [left, top, width, height] = highlightViewBox.split(" ").map(Number);
  assert.equal(left, 0);
  assert.equal(top, 0);
  const bounds = Object.freeze([0.091, 0.4381, 0.0916, 0.44972]);
  const box = highlightBox(bounds);
  assert.ok(box.width > 1 && box.height > 1);
  const roundTrip = [
    box.x / width,
    box.y / height,
    (box.x + box.width) / width,
    (box.y + box.height) / height,
  ];
  roundTrip.forEach((value, i) =>
    assert.ok(Math.abs(value - bounds[i]) < 1e-12),
  );
});

test("justification and colour changes preserve the same inner caret and highlight edges", async () => {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { OPS } = lib;
  const item = {
    fontName: "F",
    dir: "ltr",
    str: "Wi fit",
    width: 24,
    transform: [10, 0, 0, 10, 54, 710],
  };
  const ops = {
    fnArray: [
      OPS.setFont,
      OPS.setTextMatrix,
      OPS.showText,
      OPS.setFillRGBColor,
      OPS.showText,
    ],
    argsArray: [
      ["F", 10],
      [[1, 0, 0, 1, 54, 710]],
      [
        [
          { unicode: "W", width: 800 },
          { unicode: "i", width: 200 },
        ],
      ],
      ["#126650"],
      [[-500, { unicode: "ﬁ", width: 600 }, { unicode: "t", width: 300 }]],
    ],
  };
  const table = glyphPositions([{ item }], ops, lib).get(item);
  assert.deepEqual(
    Array.from(table, (x) => Math.round(x * 24)),
    [0, 8, 10, 15, 18, 21, 24],
  );
  const el = {
    dataset: {
      pdfLeft: "0.2",
      pdfRight: "0.44",
      lineTop: "0.1",
      lineBottom: "0.2",
      lineRight: "0.5",
    },
    firstChild: { textContent: item.str },
  };
  spanCarets.set(el, table);
  const [left, top, right, bottom] = printedRect(el, 3, 5, null, null);
  assert.ok(Math.abs(left - 0.35) < 1e-6 && Math.abs(right - 0.41) < 1e-6);
  assert.deepEqual([top, bottom], [0.1, 0.2]);
});

test("text repositioning, forms and repeated words retain distinct PDF advances", async () => {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { OPS } = lib;
  const a = {
    fontName: "F",
    dir: "ltr",
    str: "A B",
    width: 13,
    transform: [10, 0, 0, 10, 110, 250],
  };
  const b = { ...a, transform: [10, 0, 0, 10, 110, 230] };
  const letter = { unicode: "B", width: 500 };
  const ops = {
    fnArray: [
      OPS.paintFormXObjectBegin,
      OPS.setFont,
      OPS.beginText,
      OPS.moveText,
      OPS.showText,
      OPS.moveText,
      OPS.showText,
      OPS.setTextMatrix,
      OPS.showText,
      OPS.paintFormXObjectEnd,
    ],
    argsArray: [
      [[0.5, 0, 0, 0.5, 100, 200]],
      ["F", 20],
      null,
      [20, 100],
      [[{ unicode: "A", width: 600 }]],
      [16, 0],
      [[letter]],
      [[1, 0, 0, 1, 20, 60]],
      [[{ unicode: "A", width: 400 }, -400, letter]],
      null,
    ],
  };
  const result = glyphPositions([{ item: a }, { item: b }], ops, lib);
  assert.deepEqual(
    Array.from(result.get(a), (x) => Math.round(x * 13)),
    [0, 6, 8, 13],
  );
  assert.deepEqual(
    Array.from(result.get(b), (x) => Math.round(x * 13)),
    [0, 4, 8, 13],
  );
  for (const change of [
    { width: 29 },
    { str: "A C" },
    { fontName: "other" },
    { dir: "rtl" },
  ]) {
    assert.equal(
      glyphPositions([{ item: { ...a, ...change } }], ops, lib).size,
      0,
    );
  }
});

function span(index, str, x, y, w, h = 10, fontName = "body") {
  return {
    index,
    item: { str, fontName },
    x,
    y,
    w,
    h,
    col: 1,
    line: index,
    prefix: "",
  };
}
test("a reference on a new baseline is part of the unfinished sentence, even with a different first font", () => {
  const input = [
    span(0, "Our comparison of these two approaches is shown in", 54, 124, 239),
    span(1, "Figure 2.", 54, 136, 40, 10, "bold"),
    { ...span(2, "The results show that our method", 97, 136, 194), line: 1 },
    span(3, "reduces wait time.", 54, 148, 86),
    span(4, "Figure 3. Latency comparison.", 54, 256, 159, 9, "bold"),
    span(5, "This is part of the figure caption.", 54, 267, 160, 9, "bold"),
    span(6, "A separate paragraph starts here.", 54, 290, 160),
  ];
  const out = bodyOrder(input, [], 612, 792);
  assert.deepEqual(
    out.map((a) => a.index),
    [0, 1, 2, 3, 6],
  );
  assert.deepEqual(
    detailOrder(input, out).map((a) => a.index),
    [4, 5],
  );
});
test("a narrow abstract cannot join wider body lines across a genuine gutter", () => {
  const rows = Array.from({ length: 28 }, (_, i) => [
    span(
      i * 2,
      "Paragraph in the left column",
      i < 24 ? 88 : 71,
      150 + 12 * i,
      i < 24 ? 186 : 219,
    ),
    span(
      i * 2 + 1,
      "Paragraph in the right column",
      306,
      151 + 12 * i,
      219,
      11,
    ),
  ]).flat();
  const { order, columns } = orderNormalizedItems(rows, 595, 842, 1);
  assert.equal(columns, true);
  assert.ok(order.slice(0, 28).every((a) => a.col === 1));
  assert.ok(order.slice(28).every((a) => a.col === 2));
});
test("discarded table cells cannot break a wrapped reference in the adjacent prose", () => {
  const rows = [
    span(0, "We compare three methods as summarized in", 318, 659.9, 240, 9),
    span(1, "0.6885", 204, 664.7, 21, 8, "cell"),
    span(
      2,
      "Table 3. We report the accuracy of each method",
      318,
      670.8,
      239,
      9,
    ),
    span(3, "using held out examples from each dataset.", 318, 681.8, 240, 9),
  ].map((a) => ({ ...a, col: 0 }));
  const result = bodyOrder(
    rows,
    [
      [8, 0.87, 0.09, 0.76, 0.48, 0.87],
      [2, 0.94, 0.51, 0.76, 0.91, 0.89],
    ],
    612,
    792,
    { reorder: true },
  );
  assert.deepEqual(
    result.map((a) => a.index),
    [0, 2, 3],
  );
});
test("a one-word paragraph tail above a table is not a diagram label", () => {
  const rows = [
    span(0, "Words should remain together even between", 71, 276, 219),
    span(1, "paragraphs.", 71, 290, 50),
    span(2, "0.33", 110, 338, 19, 8, "cell"),
    span(3, "Table 1: Aggregate accuracy.", 71, 406, 211, 10, "caption"),
  ];
  const result = bodyOrder(
    rows,
    [
      [8, 0.89, 0.12, 0.36, 0.48, 0.47],
      [2, 0.93, 0.11, 0.1, 0.49, 0.35],
    ],
    595,
    842,
  );
  assert.deepEqual(
    result.map((a) => a.item.str),
    [rows[0].item.str, "paragraphs."],
  );
});
test("clipped figure strings cannot leak into prose and a shared font remains selectable", async () => {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { OPS } = lib;
  const entries = [
    span(0, "unrelated label", 50, 120, 82, 9, "figure"),
    span(1, "visible label", 340, 120, 60, 9, "figure"),
    span(2, "ordinary prose", 50, 122, 202),
  ];
  const ops = {
    fnArray: [
      OPS.save,
      OPS.transform,
      OPS.paintFormXObjectBegin,
      OPS.setFont,
      OPS.showText,
      OPS.paintFormXObjectEnd,
      OPS.restore,
    ],
    argsArray: [
      null,
      [0.5, 0, 0, 0.5, 300, 600],
      [null, [0, 0, 400, 200]],
      ["figure", 9],
      [],
      null,
      null,
    ],
  };
  const visible = () =>
    visibleFormText(entries, [1, 0, 0, -1, 0, 792], ops, lib);
  assert.deepEqual(
    visible().map((a) => a.index),
    [1, 2],
  );
  ops.fnArray.push(OPS.setFont, OPS.showText);
  ops.argsArray.push(["figure", 10], []);
  assert.deepEqual(visible(), entries);
});
test("a captioned PDF form keeps its labels selectable outside the body, including transparent groups", async () => {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { OPS } = lib;
  const rows = [
    span(0, "Sentence one", 320, 116, 53, 7, "panel"),
    span(1, "Sentence two", 414, 116, 52, 7, "panel"),
    span(2, "Single sentence", 365, 178, 63, 7, "panel"),
    span(3, "Figure 4: Two inputs.", 326, 210, 118, 9),
    span(4, "The paragraph resumes in this column.", 310, 237, 187),
  ];
  const matrix = [0.5, 0, 0, 0.5, 300, 600];
  const bbox = [0, 0, 400, 200];
  for (const grouped of [true, false]) {
    const ops = {
      fnArray: [
        OPS.paintFormXObjectBegin,
        OPS.setFont,
        OPS.showText,
        OPS.paintFormXObjectEnd,
      ],
      argsArray: [[matrix, grouped ? null : bbox], ["panel", 7], [], []],
    };
    if (grouped) {
      ops.fnArray.unshift(OPS.beginGroup);
      ops.argsArray.unshift([{ matrix, bbox }]);
      ops.fnArray.push(OPS.endGroup);
      ops.argsArray.push([]);
    }
    const placed = () =>
      visibleFormText(rows, [1, 0, 0, -1, 0, 792], ops, lib, false);
    const items = placed();
    assert.equal(items.length, rows.length);
    assert.equal(rows[0].form, undefined);
    assert.deepEqual(items[0].form, [300, 92, 500, 192]);
    const body = bodyOrder(items, [], 612, 792);
    assert.deepEqual(
      body.map((a) => a.index),
      [4],
    );
    assert.deepEqual(
      detailOrder(items, body).map((a) => a.index),
      [0, 1, 2, 3],
    );
    const noCaption = items.filter((a) => a.index !== 3);
    assert.equal(bodyOrder(noCaption, [], 612, 792).length, 4);
    ops.fnArray.push(OPS.setFont, OPS.showText);
    ops.argsArray.push(["panel", 10], []);
    assert.equal(bodyOrder(placed(), [], 612, 792).length, 4);
  }
});
test("ordinary text in a wrapper or under a separate figure caption is not a diagram label", () => {
  for (const bounds of [
    [50, 140, 270, 250],
    [0, 0, 612, 792],
  ]) {
    const items = [
      span(0, "small", 54, 154, 21, 7),
      span(1, "typeset", 54, 167, 35, 7),
      span(2, "formula", 54, 180, 35, 7),
      span(3, "A complete paragraph in the normal text font.", 54, 217, 212),
    ].map((a) => ({ ...a, form: bounds }));
    const caption = span(4, "Fig. 2: Printed output.", 61, 265, 129, 9);
    const selected = (input) =>
      bodyOrder(input, [], 612, 792).map((a) => a.index);
    assert.deepEqual(selected([...items, caption]), [0, 1, 2, 3]);
    const short = items.slice(0, 3);
    assert.deepEqual(selected([...short, { ...caption, x: 318 }]), [0, 1, 2]);
    assert.deepEqual(selected([...short, { ...caption, y: 380 }]), [0, 1, 2]);
    if (bounds[0] === 0)
      assert.deepEqual(selected([...short, caption]), [0, 1, 2]);
  }
});
test("a narrow superscript precedes its wider subscript when their origins overlap", () => {
  const items = [
    span(0, "bins S", 172, 547.1, 42, 9),
    span(1, "𝐴", 214.5, 543.9, 5.1, 7.3),
    span(2, "1", 214.3, 550.4, 3.4, 7.3),
    span(3, ",tag", 217.5, 550.4, 12, 7.3),
    span(4, "=1", 229.7, 550.4, 7.7, 7.3),
    span(5, "and more", 242, 547.1, 39, 9),
  ];
  assert.deepEqual(
    orderNormalizedItems(items, 612, 792, 4).order.map((a) => a.index),
    [0, 1, 2, 3, 4, 5],
  );
});
test("a left heading between two right baselines does not merge right lines", () => {
  const entries = [
    span(0, "5 Experiments", 54, 345.3, 130, 12),
    span(1, "Right hand first line", 317, 340.2, 222, 10),
    span(2, "Right hand next line", 317, 351.2, 232, 10),
  ];
  const { order } = orderNormalizedItems(entries, 612, 792, 5, {
    left: 295,
    split: 306,
    right: 317,
  });
  assert.deepEqual(
    order.map((a) => a.col),
    [1, 2, 2],
  );
  assert.notEqual(order[1].line, order[2].line);
  assert.equal(order[2].prefix, "\n");
});
test("nested indices and stacked words keep their own order within a printed line", () => {
  const entries = [
    span(0, "Let z", 54, 212.7, 21, 9),
    span(1, "r", 75, 208.4, 3, 7.3),
    span(2, "1", 78.3, 209.5, 2.5, 5.5),
    span(3, " and H", 83, 212.7, 25, 9),
    span(4, "(", 108, 208.4, 3, 7.3),
    span(5, "j", 111, 208.4, 3, 7.3),
    span(6, ")", 114, 208.4, 3, 7.3),
    span(7, "i", 108, 214.7, 3, 7.3),
    span(8, " end", 118, 212.7, 19, 9),
    span(9, "Other column", 318, 207.2, 152, 9),
  ];
  const { order } = orderNormalizedItems(entries, 612, 792, 2, {
    left: 294,
    right: 318,
    split: 306,
  });
  assert.equal(new Set(order.slice(0, -1).map((a) => a.line)).size, 1);
  assert.deepEqual(
    order.map((a) => a.index),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
});
test("extension font operators stay with their equation below the previous line", () => {
  const text = (str, fontName, x, y, width) => ({
    str,
    fontName,
    width,
    height: 10,
    transform: [10, 0, 0, 10, x, 792 - y],
  });
  const entries = placeTextItems(
    [
      text("previous", "body", 50, 162, 238),
      text("∑", "extension", 50, 167, 10),
      text("sim(r,q)", "body", 74, 174, 120),
    ],
    { width: 612, height: 792, transform: [1, 0, 0, -1, 0, 792] },
    {
      extension: { ascent: 0.04, descent: -0.6 },
      body: { ascent: 0.8, descent: -0.2 },
    },
  );
  const { order } = orderNormalizedItems(entries, 612, 792, 2);
  assert.equal(order[1].line, order[2].line);
  assert.notEqual(order[0].line, order[2].line);
});
test("superscripts follow their base even if a line across the gutter is closer", () => {
  const input = [
    span(0, "Let n", 54, 148, 21, 9),
    span(1, "2", 75, 144.2, 4, 6, "script"),
    span(2, " be the upper bound.", 80, 148, 98, 9),
    span(3, "Unrelated column", 317, 144.3, 180, 10),
  ];
  orderNormalizedItems(input, 612, 792, 2);
  assert.equal(input[0].line, input[1].line);
  assert.equal(input[0].line, input[2].line);
  assert.equal(input[1].y, 144.2);
});
test("an explicit space survives tight justification but never follows a different reading-order neighbor", () => {
  const text = (str, x, w) => ({
    str,
    fontName: "regular",
    width: w,
    height: 9,
    transform: [9, 0, 0, 9, x, 520],
  });
  const v = { width: 612, height: 792, transform: [1, 0, 0, -1, 0, 792] };
  const entries = placeTextItems(
    [
      text("for", 54, 14),
      text(" ", 68, 1.3),
      text("𝜂", 69.3, 4.5),
      text("-threshold", 74, 49),
    ],
    v,
  );
  const { order } = orderNormalizedItems(entries, 612, 792, 1);
  assert.equal(
    order.map((a) => a.prefix + a.item.str).join(""),
    "for 𝜂-threshold",
  );
  assert.equal(
    cleanText("co-\ndesigned for ef-\nficiency and co-\noperation"),
    "co-designed for efficiency and cooperation",
  );
});
test("zero-width PDF spaces around linked references do not leak into copies", () => {
  const order = ["of [", "56", ",", "93", "],", "also [", "1", "]"].map(
    (str, i) => ({
      ...span(i, str, [20, 30, 40, 52, 62, 75, 86, 97][i], 20, 10),
      spaceAfter: i - 1,
      line: 0,
    }),
  );
  assignPrefixes(order);
  assert.equal(
    order.map((a) => a.prefix + a.item.str).join(""),
    "of [56, 93], also [ 1 ]",
  );
});
test("blank space after a short line or before an indent stays on its row while direct hits win", () => {
  const box = (element, left, y, right) => ({
    element,
    rect: [left, y, right, y + 0.01],
    baseline: y + 0.0083,
    height: 0.01,
  });
  const boxes = [
    box("first", 0.05, 0.1, 0.47),
    box("short", 0.07, 0.112, 0.26),
    box("last", 0.05, 0.124, 0.47),
    box("next column", 0.51, 0.112, 0.92),
  ];
  for (const zoom of [0.6, 1, 1.75, 3, 4]) {
    const w = 800 * zoom,
      h = 1000 * zoom;
    for (const [x, y, expected] of [
      [0.056, 0.117, "short"],
      [0.284, 0.117, "short"],
      [0.425, 0.129, "last"],
      [0.515, 0.117, "next column"],
      [0.17, 0.104, "first"],
    ]) {
      assert.equal(nearestSpan(boxes, w, h, w * x, h * y), expected);
      assert.equal(nearestSpan(boxes, w, h, w * x, h * y, "drag"), expected);
    }
  }
  assert.equal(nearestSpan(boxes, 800, 1000, 32, 780, 44), undefined);
});
test("reversing a drag keeps the same row beyond 44 px without widening double clicks", () => {
  const boxes = [
    {
      element: "body",
      rect: [0.2, 0.1, 0.6, 0.11],
      baseline: 0.1083,
      height: 0.01,
    },
    {
      element: "next",
      rect: [0.16, 0.112, 0.7, 0.122],
      baseline: 0.1203,
      height: 0.01,
    },
  ];
  for (const x of [300 - 1.64 * 28, 900 + 1.85 * 28]) {
    assert.equal(nearestSpan(boxes, 1500, 2800, x, 294, "drag"), "body");
    assert.equal(nearestSpan(boxes, 1500, 2800, x, 294), "body");
    assert.equal(nearestSpan(boxes, 1500, 2800, x, 294, 6), undefined);
  }
  assert.equal(nearestSpan(boxes, 1500, 2800, 105, 294, "drag"), undefined);
});
test("a small overhang across the estimated gutter still selects the nearer text", () => {
  const boxes = [
    {
      element: "left",
      column: 1,
      baseline: 0.1,
      height: 0.01,
      rect: [0.1, 0.092, 291 / 612, 0.102],
    },
    {
      element: "right",
      column: 2,
      baseline: 0.1,
      height: 0.01,
      rect: [306 / 612, 0.092, 0.92, 0.102],
    },
  ];
  assert.equal(
    nearestSpan(boxes, 612, 1000, 303.3, 97, 44, 303.7 / 612),
    "right",
  );
  assert.equal(nearestSpan(boxes, 612, 1000, 299, 97, 44, 303.7 / 612), "left");
});
test("selection membership is a continuous interval, including intermediate spans and element endpoints", (t) => {
  const layer = { children: [] };
  const spans = ["first", "middle", "last"].map((textContent) => {
    const el = { dataset: { line: "1" }, parentElement: layer, nodeType: 1 };
    el.firstChild = { parentElement: el, nodeType: 3, textContent };
    return el;
  });
  layer.children = spans;
  const old = globalThis.Node;
  globalThis.Node = { TEXT_NODE: 3 };
  t.after(() => {
    if (old) globalThis.Node = old;
    else delete globalThis.Node;
  });
  const collect = (range) =>
    selectedPieces(layer, range).map(({ el, from, to }) =>
      el.firstChild.textContent.slice(from, to),
    );
  assert.deepEqual(
    collect({
      startContainer: spans[0].firstChild,
      startOffset: 2,
      endContainer: spans[2].firstChild,
      endOffset: 3,
    }),
    ["rst", "middle", "las"],
  );
  assert.deepEqual(
    collect({
      startContainer: layer,
      startOffset: 1,
      endContainer: layer,
      endOffset: 2,
    }),
    ["middle"],
  );
});
