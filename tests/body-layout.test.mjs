import assert from "node:assert/strict";
import test from "node:test";
import { bodyOrder } from "../app/desk/bodyLayout.ts";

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
