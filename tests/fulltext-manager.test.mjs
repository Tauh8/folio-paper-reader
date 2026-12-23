import assert from "node:assert/strict";
import test from "node:test";
import {
  readBatchTranslateStream,
  readTranslation,
} from "../app/desk/translationStream.ts";
import {
  cancelFullTextTranslation,
  getFullTextSnapshot,
  resetFullTextManagerForTests,
  retranslateFullTextAll,
  startFullTextTranslation,
  subscribeFullText,
} from "../app/desk/fullTextManager.ts";
import { serializeMarkdown } from "../app/desk/pdfMarkdown.ts";

function sseStream(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      for (const item of chunks) {
        if (item.delayMs) {
          await new Promise((r) => setTimeout(r, item.delayMs));
        }
        if (item.hang) {
          return;
        }
        controller.enqueue(encoder.encode(item.data));
      }
      controller.close();
    },
  });
}

function makePaper(id = "paper-test") {
  return {
    id,
    title: "Test Paper",
    authors: "Author",
    venue: "Conf",
    year: 2026,
    pages: 2,
    sourceUrl: "",
    pdfUrl: "",
    folder: "",
    outline: [],
  };
}

function makeBlocks(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `p1-b${i}`,
    page: 1,
    kind: "paragraph",
    text: `Paragraph ${i} with enough academic content to form distinct batches `.repeat(
      14,
    ),
  }));
}

async function waitForPhase(paperId, predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = getFullTextSnapshot(paperId);
    if (predicate(snap)) return snap;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(
    `Timed out waiting for phase on ${paperId}, last=${JSON.stringify({
      phase: getFullTextSnapshot(paperId).phase,
      error: getFullTextSnapshot(paperId).error,
      formulaDone: getFullTextSnapshot(paperId).formulaDone,
      formulaTotal: getFullTextSnapshot(paperId).formulaTotal,
    })}`,
  );
}

test("readTranslation aborts cleanly when an SSE stream stalls past idleTimeoutMs", async () => {
  let timedOut = false;
  const resp = new Response(
    sseStream([
      {
        data: 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      },
      { hang: true },
    ]),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  await assert.rejects(
    readTranslation(
      resp,
      () => {},
      80,
      () => {
        timedOut = true;
      },
    ),
    /超时/,
  );
  assert.equal(timedOut, true);
});

test("readBatchTranslateStream handles interleaved batches, retry resets, and errors", async () => {
  const deltas = {};
  const done = {};
  const errors = {};
  const resets = [];

  const resp = new Response(
    sseStream([
      { data: ": keepalive\n\n" },
      { data: 'data: {"batchId":"b0","delta":"[[B:1]]\\n前半"}\n\n' },
      { data: 'data: {"batchId":"b1","delta":"[[B:2]]\\n旧"}\n\n' },
      { data: 'data: {"batchId":"b1","reset":true}\n\n' },
      { data: 'data: {"batchId":"b0","delta":"段"}\n\n' },
      {
        data: 'data: {"batchId":"b0","done":true,"content":"[[B:1]]\\n前半段"}\n\n',
      },
      {
        data: 'data: {"batchId":"b1","done":true,"content":"[[B:2]]\\n重试成功"}\n\n',
      },
      {
        data: 'data: {"batchId":"b2","error":"限流","fatal":false}\n\n',
      },
      { data: 'data: {"allDone":true}\n\n' },
    ]),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );

  await readBatchTranslateStream(resp, {
    onDelta: (id, full) => {
      deltas[id] = full;
    },
    onReset: (id) => {
      resets.push(id);
    },
    onDone: (id, content) => {
      done[id] = content;
    },
    onError: (id, err, fatal) => {
      errors[id] = { err, fatal };
    },
  });

  assert.deepEqual(resets, ["b1"]);
  assert.equal(deltas.b0, "[[B:1]]\n前半段");
  assert.equal(done.b0, "[[B:1]]\n前半段");
  assert.equal(done.b1, "[[B:2]]\n重试成功");
  assert.deepEqual(errors.b2, { err: "限流", fatal: false });
});

test("fullTextManager runs high concurrency, survives unsubscribe (tab switch), and recovers after cancel without sticking at 100%", async () => {
  resetFullTextManagerForTests();
  const origFetch = globalThis.fetch;

  let activeRequests = 0;
  let peakConcurrency = 0;
  let transientFailuresLeft = 1;
  let formulaCalls = 0;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/reader/formula") {
      formulaCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(
        JSON.stringify({
          latex: "x^2 + y^2 = z^2",
          confidence: "high",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === "/api/reader/translate") {
      const body = JSON.parse(String(init?.body || "{}"));
      activeRequests += 1;
      peakConcurrency = Math.max(peakConcurrency, activeRequests);
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 60);
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        if (transientFailuresLeft > 0) {
          transientFailuresLeft -= 1;
          return new Response(
            JSON.stringify({ error: "模型请求过于频繁，请稍后重试" }),
            {
              status: 429,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        const ids = [
          ...String(body.text || "").matchAll(/\[\[B:([^\]]+)\]\]/g),
        ].map((m) => m[1]);
        const content = ids.length
          ? ids.map((id) => `[[B:${id}]]\n译文-${id}`).join("\n\n")
          : `译文-${String(body.text || "").slice(0, 12)}`;
        return new Response(
          sseStream([
            {
              data:
                "data: " +
                JSON.stringify({
                  choices: [{ delta: { content }, finish_reason: "stop" }],
                }) +
                "\n\n",
            },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      } finally {
        activeRequests -= 1;
      }
    }
    return new Response(JSON.stringify({ exists: false }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    // 1. High concurrency + unsubscribe survival (switching to another paper & back)
    const paperA = makePaper("paper-bg");
    const blocksA = makeBlocks(12);
    const unsub = subscribeFullText(paperA.id, () => {});
    startFullTextTranslation({
      paper: paperA,
      totalPages: 2,
      priorityPage: 1,
      prefs: { lang: "简体中文", academic: true, fontSize: 15 },
      source: {
        kind: "custom",
        model: "test-model",
        configured: true,
        base: "http://127.0.0.1",
      },
      targetView: "split",
      extractOverride: async () => ({ pages: 2, blocks: blocksA }),
    });

    // Wait until translating, then simulate switching to another paper (unmount/unsubscribe)
    await waitForPhase(paperA.id, (s) => s.phase === "translating");
    unsub();

    // Job MUST keep translating in background and reach ready!
    const doneA = await waitForPhase(paperA.id, (s) => s.phase === "ready");
    assert.equal(doneA.desiredView, "split");
    assert.ok(
      peakConcurrency >= 4,
      `Expected concurrency >= 4 across batches, observed peak=${peakConcurrency}`,
    );
    assert.equal(
      doneA.document?.blocks.every((b) => b.translation?.startsWith("译文-")),
      true,
    );

    // 2. Cancel mid-translation & restart with pending formula — must NOT hang at 100%!
    const paperB = makePaper("paper-cancel");
    const blocksB = [
      ...makeBlocks(6),
      {
        id: "p1-eq1",
        page: 1,
        kind: "formula",
        text: "x^2 + y^2 = z^2",
      },
    ];
    startFullTextTranslation({
      paper: paperB,
      totalPages: 2,
      priorityPage: 1,
      prefs: { lang: "简体中文", academic: true, fontSize: 15 },
      source: {
        kind: "custom",
        model: "test-model",
        configured: true,
        base: "http://127.0.0.1",
      },
      targetView: "split",
      extractOverride: async () => ({ pages: 2, blocks: blocksB }),
    });

    await waitForPhase(paperB.id, (s) => s.phase === "translating");
    cancelFullTextTranslation(paperB.id);
    const pausedB = getFullTextSnapshot(paperB.id);
    assert.equal(pausedB.phase, "paused");
    assert.equal(pausedB.desiredView, "pdf");

    // Restart after cancel -> must complete both remaining text AND formula to phase="ready"
    startFullTextTranslation({
      paper: paperB,
      totalPages: 2,
      priorityPage: 1,
      prefs: { lang: "简体中文", academic: true, fontSize: 15 },
      source: {
        kind: "custom",
        model: "test-model",
        configured: true,
        base: "http://127.0.0.1",
      },
      targetView: "split",
      extractOverride: async () => ({ pages: 2, blocks: blocksB }),
    });

    const doneB = await waitForPhase(paperB.id, (s) => s.phase === "ready");
    assert.equal(doneB.desiredView, "split");
    assert.ok(formulaCalls >= 1);
    const formulaBlock = doneB.document?.blocks.find((b) => b.id === "p1-eq1");
    assert.equal(formulaBlock?.formulaLatex, "x^2 + y^2 = z^2");
  } finally {
    globalThis.fetch = origFetch;
    resetFullTextManagerForTests();
  }
});

test("fullTextManager honors LLM [[SKIP]] for headers/footers/venue boilerplate while translating real footnotes and guarding titles", async () => {
  resetFullTextManagerForTests();
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/reader/translate") {
      const body = JSON.parse(String(init?.body || "{}"));
      if (body.mode === "blocks") {
        const segs = [
          ...String(body.text || "").matchAll(
            /\[\[B:([^\]]+)\]\]\n([\s\S]*?)(?=\n\n\[\[B:|$)/g,
          ),
        ];
        const out = segs
          .map(([, id, txt]) => {
            const clean = txt.trim();
            // Simulate LLM skipping venue banner, IEEE manuscript footer, AND mistakenly trying to skip title
            if (
              id === "b-title" ||
              clean.startsWith("IEEE TRANSACTIONS") ||
              clean.startsWith("Manuscript received")
            ) {
              return `[[B:${id}]]\n[[SKIP]]`;
            }
            return `[[B:${id}]]\n译文：${clean}`;
          })
          .join("\n\n");
        return new Response(
          sseStream([
            {
              data:
                "data: " +
                JSON.stringify({
                  choices: [{ delta: { content: out }, finish_reason: "stop" }],
                }) +
                "\n\n",
            },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      // Single-block fallback recovers guarded title cleanly
      return new Response(
        sseStream([
          {
            data:
              "data: " +
              JSON.stringify({
                choices: [
                  {
                    delta: { content: `标题译文：${String(body.text || "")}` },
                    finish_reason: "stop",
                  },
                ],
              }) +
              "\n\n",
          },
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    }
    return new Response(JSON.stringify({ exists: false }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const paper = makePaper("paper-skip");
    const blocks = [
      {
        id: "b-title",
        page: 1,
        kind: "title",
        text: "Cross-camera Trajectories",
      },
      {
        id: "b-header",
        page: 1,
        kind: "paragraph",
        text: "IEEE TRANSACTIONS ON IMAGE PROCESSING, VOL. 32, 2023",
      },
      {
        id: "b-body",
        page: 1,
        kind: "paragraph",
        text: "We propose a spatio-temporal model for person retrieval.",
      },
      {
        id: "b-ieee-fn",
        page: 1,
        kind: "footnote",
        text: "Manuscript received Jan 1, 2023. The authors are with Sun Yat-sen University.",
      },
      {
        id: "b-real-fn",
        page: 1,
        kind: "footnote",
        text: "1 Code and dataset are available at https://example.org/ptd.",
      },
    ];
    const source = {
      kind: "custom",
      model: "test-model",
      configured: true,
      base: "http://127.0.0.1",
    };

    startFullTextTranslation({
      paper,
      totalPages: 1,
      priorityPage: 1,
      prefs: { lang: "简体中文", academic: true, fontSize: 15 },
      source,
      targetView: "split",
      extractOverride: async () => ({ pages: 1, blocks }),
    });

    const done = await waitForPhase(paper.id, (s) => s.phase === "ready");
    const byId = new Map(done.document.blocks.map((b) => [b.id, b]));

    // Title guardrail MUST reject bogus [[SKIP]] and recover real translation
    assert.equal(byId.get("b-title")?.omitted, undefined);
    assert.equal(
      byId.get("b-title")?.translation,
      "标题译文：Cross-camera Trajectories",
    );

    // Journal header & IEEE manuscript footer MUST be omitted and NOT translated
    assert.equal(byId.get("b-header")?.omitted, true);
    assert.equal(byId.get("b-header")?.translation, undefined);
    assert.equal(byId.get("b-ieee-fn")?.omitted, true);
    assert.equal(byId.get("b-ieee-fn")?.translation, undefined);

    // Body paragraph & real academic footnote MUST be kept and translated!
    assert.equal(byId.get("b-body")?.omitted, undefined);
    assert.ok(byId.get("b-body")?.translation?.startsWith("译文："));
    assert.equal(byId.get("b-real-fn")?.omitted, undefined);
    assert.ok(
      byId.get("b-real-fn")?.translation?.includes("https://example.org/ptd"),
    );

    // Markdown export omits boilerplate while keeping translated real footnote
    const md = serializeMarkdown(done.document, "translated", "images/");
    assert.ok(!md.includes("IEEE TRANSACTIONS"));
    assert.ok(!md.includes("Manuscript received"));
    assert.ok(md.includes("标题译文：Cross-camera Trajectories"));
    assert.ok(md.includes("脚注（第 1 页）"));

    // Retranslate all resets omitted flags and re-evaluates cleanly
    retranslateFullTextAll({
      paper,
      totalPages: 1,
      priorityPage: 1,
      prefs: { lang: "简体中文", academic: true, fontSize: 15 },
      source,
    });
    const redone = await waitForPhase(
      paper.id,
      (s) => s.phase === "ready" && s.completionSeq > done.completionSeq,
    );
    assert.equal(
      redone.document.blocks.find((b) => b.id === "b-ieee-fn")?.omitted,
      true,
    );
  } finally {
    globalThis.fetch = origFetch;
    resetFullTextManagerForTests();
  }
});
