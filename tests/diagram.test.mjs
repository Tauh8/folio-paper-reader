import assert from "node:assert/strict";
import { test } from "node:test";
import {
  diagramInCode,
  diagramSource,
  prepareMarkdown,
  quoteFlowLabels,
} from "../app/desk/diagramText.ts";

test("recognizes model code fences and keeps programming examples as code", () => {
  assert.ok(diagramInCode("Mermaid", "pie title 方法"));
  assert.ok(diagramInCode("text", "sequenceDiagram\nA->>B: 请求"));
  assert.ok(diagramInCode("", "graph LR; A-->B;"));
  assert.equal(diagramInCode("python", "flowchart TD"), false);
  assert.equal(diagramInCode("", "A reference to flowchart"), false);
});
test("ignores diagram configuration without dropping any graph edges", () => {
  const g = "flowchart TD\n A --> B\n B --> C";
  assert.equal(
    diagramSource(
      '---\ntitle: 流程图\n---\n%%{init: {"theme":"dark"}}%%\n' +
        g +
        "\n linkStyle 1 stroke:blue",
    ),
    g,
  );
  assert.throws(() => diagramSource("%%{init: {\nflowchart TD"));
  assert.throws(() => diagramSource("flowchart TD\n" + "x".repeat(16000)));
});
test("quotes academic labels without removing the final edge or changing a database shape", () => {
  const g = "flowchart TD\n A[输入 (q)] --> B{准确率 (R)?}\n B --> C[(数据库)]";
  assert.equal(
    quoteFlowLabels(g),
    'flowchart TD\n A["输入 (q)"] --> B{"准确率 (R)?"}\n B --> C[(数据库)]',
  );
  assert.equal(
    quoteFlowLabels("sequenceDiagram\nA->>B: R(q)"),
    "sequenceDiagram\nA->>B: R(q)",
  );
});
test("preserves fenced code inside Markdown lists, plus prose math and citations", () => {
  const raw =
    '1. 图\n\n   ~~~Mermaid\n   flowchart LR\n   A["x_{i}"] --> B\n   ~~~\n\n2. 公式 \\(x+y\\) [第 2 页]';
  assert.equal(
    prepareMarkdown(raw).markdown,
    raw
      .replace("\\(x+y\\)", "\u0024x+y\u0024")
      .replace("[第 2 页]", "[第 2 页](#page-2)"),
  );
});
test("renders a standalone diagram while keeping subsequent paragraphs and code examples", () => {
  const g = "flowchart TD\n A --> B",
    raw = "见下图\n\n" + g + "\n\n**结论**";
  assert.equal(
    prepareMarkdown(raw).markdown,
    "见下图\n\n~~~mermaid\n" + g + "\n~~~\n\n**结论**",
  );
  assert.equal(
    prepareMarkdown("~~~~text\n" + g + "\n~~~\n~~~~").markdown,
    "~~~~text\n" + g + "\n~~~\n~~~~",
  );
});

test("only a complete diagram is measured during a streamed answer", () => {
  const first = "~~~mermaid\nflowchart TD\n A-->B";
  for (const tail of ["", "\n", "\n~~", "\n```", "\n~~~partial"]) {
    assert.equal(prepareMarkdown(first + tail).openLine, 1);
  }
  const closed = first + "\n~~~";
  assert.equal(prepareMarkdown(closed).openLine, undefined);
  const both = prepareMarkdown(
    closed + "\n\n\\[x+y\\]\n\n> ````mermaid\n> graph LR\n> A-->B\n> ```",
  );
  assert.equal(both.markdown.split("\n")[both.openLine - 1], "> ````mermaid");
  assert.equal(prepareMarkdown(both.markdown + "`").openLine, undefined);
  const bare = "graph TD\nA-->B";
  assert.equal(prepareMarkdown(bare).openLine, 1);
  assert.equal(prepareMarkdown(bare + "\n").openLine, 1);
  assert.equal(prepareMarkdown(bare + "\n\n后续内容").openLine, undefined);
});

test("promotes single-line $$ display math while keeping Markdown table cells intact", () => {
  const standalone =
    "迭代求解：\n$$\\Upsilon(v_p, v_q) = \\frac{a}{b}$$\n初值为 0";
  assert.equal(
    prepareMarkdown(standalone).markdown,
    "迭代求解：\n$$\n\\Upsilon(v_p, v_q) = \\frac{a}{b}\n$$\n初值为 0",
  );
  const inlineWithProse = "关键公式：$$x + y = z$$（式 8）";
  assert.equal(
    prepareMarkdown(inlineWithProse).markdown,
    "关键公式：\n$$\nx + y = z\n$$\n（式 8）",
  );
  const tableRow =
    "| 方法 | 公式 | mAP |\n| --- | --- | --- |\n| +NFC | $$\\Lambda^p(e_{pq})$$ | 83.92 |";
  assert.equal(prepareMarkdown(tableRow).markdown, tableRow);
  const backtick = "代码 `$$x$$` 不变";
  assert.equal(prepareMarkdown(backtick).markdown, backtick);
});
