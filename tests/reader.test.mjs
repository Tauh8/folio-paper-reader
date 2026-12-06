import assert from "node:assert/strict";
import test from "node:test";
import { mergeTurn } from "../app/desk/chatHistory.ts";
import { readTranslation } from "../app/desk/translationStream.ts";
import { abstractSection } from "../app/desk/pdfText.ts";
import { titleMessages } from "../app/api/reader/titleMessages.ts";

test("title translation isolates a labelled abstract from the following section", () => {
  assert.equal(
    abstractSection("We compare abstract interpretation methods."),
    null,
  );
  for (const boundary of [
    "Index Terms—documents",
    "PVLDB Reference Format:",
    "1\nIntroduction",
  ]) {
    assert.deepEqual(
      abstractSection(
        "Abstract—We study infor-\nmation retrieval.\n" +
          boundary +
          "\nBody text.",
      ),
      {
        text: "We study information retrieval.",
        ended: true,
      },
    );
  }
  assert.equal(
    abstractSection("摘要：使用向量检索。\n关键词：索引").text,
    "使用向量检索。",
  );
});

test("title requests send a single title and optional abstract as model data", () => {
  const title = "Working with streams";
  const abstract = "Streams denote incremental database changes.";
  const [prompt, data] = titleMessages(title, abstract, "简体中文");
  assert.match(prompt.content, /只返回一行译名/);
  assert.deepEqual(JSON.parse(data.content), { title, abstract });
  assert.deepEqual(
    JSON.parse(titleMessages(title, "", "简体中文")[1].content),
    { title },
  );
});

const user = (id) => ({ id, role: "user", content: id });
const answer = (id, content, incomplete = true) => ({
  id,
  runId: id,
  role: "assistant",
  content,
  incomplete,
  attempt: 1,
});
test("interleaved windows preserve both questions and answers", () => {
  const q1 = user("q1"),
    q2 = user("q2");
  let history = mergeTurn([], q1, answer("a", "开"));
  history = mergeTurn(history, q2, answer("b", "另一个回答", false));
  history = mergeTurn(history, q1, answer("a", "完整回答", false));
  assert.deepEqual(
    history.map((m) => m.content),
    ["q1", "完整回答", "q2", "另一个回答"],
  );
});
test("late partial results and prior attempts cannot overwrite a completed answer", () => {
  const done = { ...answer("a", "论证完整", false), attempt: 2 };
  const history = [user("q"), done];
  for (const stale of [
    answer("a", "旧轮", false),
    { ...done, content: "迟到的片段", incomplete: true },
  ]) {
    assert.deepEqual(mergeTurn(history, history[0], stale), history);
  }
});
test("resuming a legacy turn upgrades the answer without duplicating messages", () => {
  const q = { role: "user", content: "解释" },
    legacy = { role: "assistant", content: "已" };
  assert.deepEqual(
    mergeTurn([q, legacy], q, answer("a", "完成", false)).map((m) => m.content),
    ["解释", "完成"],
  );
});
const chunk = (text, finish = null) =>
  "data: " +
  JSON.stringify({
    choices: [{ delta: { content: text }, finish_reason: finish }],
  }) +
  "\r\n\r\n";
test("UTF-8 and SSE boundaries may split on every byte", async () => {
  const bytes = new TextEncoder().encode(
    chunk("中🙂") + chunk("文") + "data: [DONE]",
  );
  const stream = new ReadableStream({
    start(c) {
      for (const b of bytes) c.enqueue(Uint8Array.of(b));
      c.close();
    },
  });
  assert.equal(await readTranslation(new Response(stream), () => {}), "中🙂文");
});
test(
  "a terminal event completes even if the server keeps the socket open",
  { timeout: 1500 },
  async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(chunk("完成", "stop") + chunk("无效尾帧")),
        );
      },
      cancel() {
        cancelled = true;
      },
    });
    assert.equal(await readTranslation(new Response(stream), () => {}), "完成");
    assert.equal(cancelled, true);
  },
);
test("truncation, early closure and content filtering preserve partial text and report failure", async () => {
  for (const [finish, err] of [
    ["length", /输出上限/],
    [null, /未完整/],
    ["content_filter", /提前结束/],
  ]) {
    let seen = "";
    await assert.rejects(
      readTranslation(new Response(chunk("部分译文", finish)), (s) => {
        seen = s;
      }),
      err,
    );
    assert.equal(seen, "部分译文");
  }
});

test("PDF selection distinguishes broken ligatures by encoding and advance", async () => {
  const { readSubsetText } = await import("../app/desk/pdfText.ts");
  const font = {
    differences: ["f_f", "f_i", "f_l"],
    widths: [582, 560, 540],
    toUnicode: { _map: ["\uffff", "\uffff", "\uffff"] },
  };
  assert.equal(readSubsetText("\uffff", 581.98, font), "ff");
  assert.equal(readSubsetText("\uffff", 560, font), "fi");
  assert.equal(readSubsetText("\uffff", 599, font), "\uffff");
  assert.equal(
    readSubsetText("\uffff", 560, { ...font, widths: [560, 560, 540] }),
    "\uffff",
  );
});
test("wrapped abstract preserves compound words and joins split syllables", async () => {
  const { cleanText } = await import("../app/desk/pdfText.ts");
  assert.equal(cleanText("a k-\ncore"), "a k-core");
  assert.equal(
    cleanText("machine-\nautomated analysis"),
    "machine-automated analysis",
  );
  assert.equal(
    cleanText("ca-\npabilities, up-to-\ndate, vector-\nbased, plug-\nand-play"),
    "capabilities, up-to-date, vector-based, plug-and-play",
  );
});
