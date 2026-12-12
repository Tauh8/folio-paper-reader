import test from "node:test";
import assert from "node:assert/strict";
import { eraserGesture } from "../app/desk/eraser.ts";
import {
  replaceMarks,
  replay,
  orderNotes,
  wantsMargin,
  arrangeNotes,
} from "../app/desk/marks.ts";

const pen = (id, y) => ({
  id,
  kind: "ink",
  revision: 4,
  width: 3,
  segments: [
    {
      page: 1,
      points: [
        [0.1, y],
        [0.9, y],
      ],
      rects: [],
    },
  ],
});
const note = (id, l, t, page = 1) => ({
  id,
  kind: "highlight",
  revision: 2,
  text: "一段话",
  color: "#a4d7c5",
  segments: [{ page, rects: [[l, t, l + 0.3, t + 0.02]] }],
});
const size = { width: 800, height: 1200 };

test("one quick sweep clips sparse ink in screen pixels and preserves unrelated notes", () => {
  const marks = [pen("a", 0.35), pen("b", 0.5), note("c", 0.45, 0.4)];
  const erase = eraserGesture(marks, 1, size, 8, "partial");
  assert.deepEqual(erase([0.5, 0.05]), []);
  const changes = erase([0.5, 0.95]);
  assert.equal(changes.length, 2);
  for (const { before, after } of changes) {
    assert.equal(before.segments.length, 1);
    assert.equal(after.width, 3);
    const [l, r] = after.segments;
    assert.ok(Math.abs(l.points.at(-1)[0] - 0.49) < 0.001);
    assert.ok(Math.abs(r.points[0][0] - 0.51) < 0.001);
  }
  assert.equal(replaceMarks(marks, changes)[2], marks[2]);
});

test("stroke and whole mark erasers hit only their page and chosen kinds", () => {
  const marks = [pen("a", 0.35), note("b", 0.1, 0.34), note("c", 0.1, 0.34, 2)];
  assert.deepEqual(
    eraserGesture(
      marks,
      1,
      size,
      7,
      "stroke",
    )([0.2, 0.35]).map((e) => e.before.id),
    ["a"],
  );
  assert.deepEqual(
    eraserGesture(
      marks,
      1,
      size,
      7,
      "mark",
    )([0.2, 0.35]).map((e) => e.before.id),
    ["a", "b"],
  );
  assert.deepEqual(eraserGesture(marks, 1, size, 7, "mark")([0.5, 0.75]), []);
});

test("a split pen mark can be erased as one mark or as separate strokes", () => {
  const cut = eraserGesture([pen("a", 0.5)], 1, size, 10, "partial");
  const split = cut([0.5, 0.5])[0].after;
  assert.equal(split.segments.length, 2);
  for (const x of [0.2, 0.8]) {
    const point = [x, 0.5];
    const stroke = eraserGesture([split], 1, size, 7, "stroke")(point);
    assert.equal(stroke[0].after.segments.length, 1);
    const whole = eraserGesture([split], 1, size, 7, "mark")(point);
    assert.deepEqual(replaceMarks([split], whole), []);
    const undo = replay([], whole, false);
    assert.deepEqual(undo[0].after.segments, split.segments);
  }
});

test("a pen dot is erasable and a partial cut keeps untouched segments", () => {
  const m = pen("a", 0.5);
  m.segments[0].points = [
    [0.5, 0.5],
    [0.5, 0.5],
  ];
  assert.equal(
    eraserGesture([m], 1, size, 5, "partial")([0.5, 0.5])[0].after,
    undefined,
  );
  m.segments.push({
    page: 2,
    points: [
      [0.1, 0.2],
      [0.2, 0.4],
    ],
    rects: [],
  });
  assert.deepEqual(
    eraserGesture([m], 1, size, 5, "partial")([0.5, 0.5])[0].after.segments,
    [m.segments[1]],
  );
});

test("a group can be restored and replayed against fresh revisions", () => {
  const a = pen("a", 0.3),
    b = pen("b", 0.5);
  const gesture = [
    { before: a },
    { before: b, after: { ...b, width: 1, revision: 5 } },
  ];
  const saved = replaceMarks([a, b], gesture);
  const restore = replay(saved, gesture, false);
  assert.deepEqual(
    restore.map((e) => e.after.revision),
    [0, 5],
  );
  const restored = replaceMarks(
    saved,
    restore.map(({ before, after }) => ({
      before,
      after: { ...after, revision: after.revision + 1 },
    })),
  );
  const redo = replay(restored, gesture, true);
  assert.deepEqual(
    redo.map((e) => e.before.revision),
    [1, 6],
  );
  assert.equal(redo[1].after.revision, 6);
  assert.equal(replaceMarks(restored, redo)[0].width, 1);
});

test("legacy Harness notes appear without opening icons and keep column order", () => {
  const left = note("00000000-0000-5000-8000-000000000000", 0.1, 0.6);
  const right = note("b", 0.54, 0.54),
    third = note("c", 0.55, 0.8),
    next = note("d", 0.1, 0.15, 2);
  assert.equal(
    wantsMargin({ ...left, margin: null, text: "大意".repeat(140) }),
    true,
  );
  assert.equal(wantsMargin({ ...left, placement: "pin" }), false);
  assert.equal(wantsMargin(right), false);
  assert.equal(wantsMargin({ ...right, placement: "margin" }), true);
  assert.deepEqual(orderNotes([right, left, third, next]), [
    left,
    right,
    third,
    next,
  ]);
});

test("the rail packs upward at the foot and becomes scrollable on overflow", () => {
  for (let n = 1; n <= 28; n++) {
    const heights = Array.from({ length: n }, (_, i) => 32 + 17 * (i % 4));
    const tops = arrangeNotes(
      heights.map((_, i) => 760 - i * 4),
      heights,
      800,
    );
    assert.ok(tops[0] >= 14);
    for (let i = 1; i < n; i++)
      assert.ok(tops[i] >= tops[i - 1] + heights[i - 1] + 14);
    if (heights.reduce((v, h) => v + h + 14, 14) <= 800)
      assert.ok(tops.at(-1) + heights.at(-1) <= 786);
    else assert.equal(tops[0], 14);
  }
});
