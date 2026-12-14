import assert from "node:assert/strict";
import { test } from "node:test";
import { flowDrawing, readFlow, wrapLabel } from "../app/desk/flowLayout.ts";
import { traceFlow } from "../app/desk/flowTrace.ts";

function measure(s) {
  return [...s].reduce(
    (sum, c) => sum + (/[\u0000-\u007f]/.test(c) ? 7 : 13),
    0,
  );
}
function example(labels, edges, direction = "TB") {
  return {
    steps: labels.map((label) => ({ label, shape: "square" })),
    links: edges.map(([from, to, label = ""]) => ({
      from,
      to,
      label,
      stroke: "normal",
      arrow: "arrow_point",
    })),
    direction,
  };
}

test("keeps academic terms, percent signs, numbers and Chinese punctuation together", () => {
  const lines = wrapLabel(
    "目标 ≥90.5% 的召回率，要求 BRCA1 相关的药物",
    88,
    measure,
  );
  assert.ok(lines.some((s) => s.includes("≥90.5%")));
  assert.ok(lines.some((s) => s.includes("BRCA1")));
  assert.ok(lines.every((s) => measure(s) <= 88 && !s.startsWith("，")));
  const word = "FineGrainedDistillation";
  const pieces = wrapLabel(word, 55, measure);
  assert.equal(pieces.join(""), word);
  assert.ok(pieces.every((s) => measure(s) <= 55));
  assert.deepEqual(wrapLabel("预训练\n\n微调", 80, measure), [
    "预训练",
    "微调",
  ]);
});

test("compact and expanded parallel comparisons align metrics, rows and branch colors", () => {
  const f = example(
    [
      "查询：找到与 BRCA1 相关的药物，要求 ≥90% 召回",
      "纯检索\n召回 13% 精度 100%",
      "失败：图不全导致漏答",
      "未校准推理 召回 92% 精度 58%",
      "达标但精度崩溃",
      "ConRAD\n召回 ≥90% 精度 94%",
      "达标且精度最高",
    ],
    [
      [0, 1],
      [1, 2],
      [0, 3],
      [3, 4],
      [0, 5],
      [5, 6],
    ],
  );
  for (const wide of [false, true]) {
    const { nodes, width, edges } = flowDrawing(f, wide, measure);
    if (!wide) assert.ok(width <= 350);
    assert.deepEqual(nodes[5].lines, ["ConRAD", "召回 ≥90%", "精度 94%"]);
    for (const i of [1, 3, 5]) {
      assert.equal(nodes[i].y, nodes[1].y);
      assert.equal(nodes[i].height, nodes[1].height);
      assert.equal(nodes[i].lines.length, 3);
      assert.equal(nodes[i].x, nodes[i + 1].x);
      assert.equal(nodes[i].tone, nodes[i + 1].tone);
    }
    assert.equal(
      new Set([nodes[1], nodes[3], nodes[5]].map((n) => n.tone)).size,
      3,
    );
    assert.equal(edges.length, 6);
  }
});

test("rejects unsupported Mermaid features as a unit instead of dropping edges or labels", () => {
  const vertices = new Map([
    ["A", { id: "A", text: "a &amp; b<br>c" }],
    ["结果", { id: "结果", type: "cylinder" }],
  ]);
  const edge = { start: "A", end: "结果", text: "是", stroke: "dotted" };
  const db = {
    getVertices: () => vertices,
    getDirection: () => "RL",
    getEdges: () => [edge],
    getSubGraphs: () => [],
  };
  const f = readFlow(db);
  assert.equal(f.steps[0].label, "a & b\nc");
  assert.equal(f.steps[1].shape, "cylinder");
  assert.equal(f.links[0].stroke, "dotted");
  assert.equal(f.direction, "RL");
  assert.equal(readFlow({ ...db, getSubGraphs: () => [{}] }), null);
  for (const e of [
    { end: "A" },
    { end: "Z" },
    { type: "arrow_cross" },
    { text: "<i>word</i>" },
    { length: 2 },
    { stroke: "invisible" },
  ])
    assert.equal(
      readFlow({ ...db, getEdges: () => [{ ...edge, ...e }] }),
      null,
    );
  assert.equal(readFlow({ ...db, getEdges: () => [edge, edge] }), null);
  vertices.get("A").labelType = "markdown";
  assert.equal(readFlow(db), null);
});

test("narrow sidebars fold a long horizontal path without losing direction, labels or edges", () => {
  for (const direction of ["TB", "BT", "LR", "RL"]) {
    const f = example(
      ["甲", "乙", "丙"],
      [
        [0, 1, "检索"],
        [1, 2, "生成"],
      ],
      direction,
    );
    const sign = direction === "BT" || direction === "RL" ? -1 : 1;
    const compact = flowDrawing(f, false, measure);
    assert.equal(Math.sign(compact.nodes[1].y - compact.nodes[0].y), sign);
    const large = flowDrawing(f, true, measure);
    const axis = direction === "TB" || direction === "BT" ? "y" : "x";
    assert.equal(Math.sign(large.nodes[1][axis] - large.nodes[0][axis]), sign);
    assert.deepEqual(
      large.edges.map((e) => e.lines[0]),
      ["检索", "生成"],
    );
    for (const e of large.edges)
      assert.ok(Number.isFinite(e.x + e.y) && !e.path.includes("NaN"));
  }
});

test("return arrows have distinct ports, cycles terminate, and siblings sharing a destination stay dimmed", () => {
  const f = example(
    ["文献库", "抽取", "充分？", "回答", "检索"],
    [
      [0, 1],
      [1, 2],
      [2, 3, "是"],
      [2, 4, "否"],
      [4, 1],
    ],
  );
  f.steps[2].shape = "diamond";
  const { edges } = flowDrawing(f, false, measure);
  assert.notEqual(edges[1].tail.x, edges[4].head.x);
  assert.notEqual(edges[3].head.x, edges[4].tail.x);
  assert.equal(traceFlow(edges, 1).edges.size, 5);
  const diamond = example(
    ["A", "B", "C", "D"],
    [
      [0, 1],
      [0, 2],
      [1, 3],
      [2, 3],
    ],
  );
  const trace = traceFlow(diamond.links, 1);
  assert.deepEqual(trace.nodes, new Set([0, 1, 3]));
  assert.deepEqual(trace.edges, new Set([0, 2]));
});

test("fan-out and fan-in graphs stay inside the drawing and don't overlap", () => {
  for (const direction of ["TB", "BT", "LR", "RL"]) {
    for (let n = 1; n <= 8; n++) {
      const ids = Array.from({ length: n }, (_, i) => i + 1);
      const f = example(
        ["输入", ...ids.map((i) => "训练阶段 " + i), "结束"],
        ids.flatMap((i) => [
          [0, i],
          [i, n + 1, "步骤 " + i],
        ]),
        direction,
      );
      for (const wide of [true, false]) {
        const { nodes, edges, width, height } = flowDrawing(f, wide, measure);
        assert.equal(edges.length, n * 2);
        const tips = edges
          .filter((e) => e.to === n + 1)
          .map((e) => [e.head.x, e.head.y].join("/"));
        assert.equal(new Set(tips).size, n);
        for (const [i, a] of nodes.entries()) {
          assert.ok(
            a.x >= a.width / 2 &&
              a.y >= a.height / 2 &&
              a.x + a.width / 2 <= width &&
              a.y + a.height / 2 <= height,
          );
          for (const b of nodes.slice(i + 1)) {
            assert.ok(
              Math.abs(a.x - b.x) * 2 >= a.width + b.width ||
                Math.abs(a.y - b.y) * 2 >= a.height + b.height,
            );
          }
        }
      }
    }
  }
});
