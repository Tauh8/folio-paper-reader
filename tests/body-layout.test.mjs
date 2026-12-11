import assert from "node:assert/strict";
import test from "node:test";
import { bodyOrder, marginLineNumbers } from "../app/desk/bodyLayout.ts";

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
  assert.deepEqual(bodyOrder(items, [caption], 600, 500), [before, after]);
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
