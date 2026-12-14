import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  providers,
  defaultsFor,
  providerFor,
} from "../app/desk/modelProviders.ts";
import {
  scopeError,
  matchPapers,
  paperGroups,
  folderLabel,
  toggleGroup,
} from "../app/desk/researchScope.ts";

import {
  conversations,
  providerId,
  recentHistory,
} from "../app/desk/researchChat.ts";
import { readEvents } from "../app/desk/chatStream.ts";
const local = {
  id: "local",
  title: "Training Transformers",
  translatedTitle: "训练方法",
  authors: "Head et al.",
  folder: "Reading / Models",
  year: 2026,
  availability: "local",
};
const ref = {
  id: "ref",
  title: "One",
  availability: "reference",
  doi: "10.1122/MixedCase",
};

test("chat accepts any number of attachments up to the folder limit, notes cap at six", () => {
  const papers = Array.from({ length: 7 }, (_, i) => ({
    ...local,
    id: String(i),
  }));
  for (const kind of ["ask", "notes"]) {
    assert.equal(!!scopeError(kind, []), kind !== "ask");
    assert.ok(scopeError(kind, [...papers.slice(0, 2), ref]));
    assert.equal(scopeError(kind, papers.slice(0, 2)), "");
    assert.equal(scopeError(kind, papers.slice(0, 6)), "");
    assert.equal(!!scopeError(kind, papers), kind === "notes");
  }
  assert.equal(scopeError("ask", [local]), "");
  assert.equal(scopeError("citations", [ref, ...papers]), "");
});

test("the picker searches the displayed and translated titles, authors, folders, year and DOI", () => {
  const all = [ref, local];
  for (const term of ["trainING", "训练", "HEAD", " models  ", "2026"]) {
    assert.deepEqual(matchPapers(all, term), [local]);
  }
  assert.deepEqual(matchPapers(all, "10.1122/mixedcase"), [ref]);
  assert.deepEqual(matchPapers(all, "   "), all);
  assert.deepEqual(matchPapers(all, "something missing"), []);
});

function message(n, extra = {}) {
  return {
    id: String(n),
    thread: "a",
    provider: "first",
    ids: [],
    status: "done",
    question: "Q" + n,
    result: { answer: "A" + n },
    ...extra,
  };
}
test("old single answers and multi-turn conversations are grouped in reading order", () => {
  const legacy = message(1, { thread: undefined, provider: undefined });
  const tasks = [message(4), message(3, { thread: "b" }), message(2), legacy];
  const groups = conversations(tasks);
  assert.deepEqual([...groups.keys()], ["a", "b", "1"]);
  assert.deepEqual(
    groups.get("a").map((x) => x.id),
    ["2", "4"],
  );
  assert.equal(groups.get("1")[0], legacy);
  assert.equal(tasks[0].id, "4");
  assert.deepEqual(recentHistory(tasks, "1", [], "first"), []);
});
test("only six complete exchanges in this conversation can reach the next prompt", () => {
  const tasks = [
    message(13, { thread: "other" }),
    message(12, { status: "failed" }),
    message(11, { status: "stopped" }),
    message(10, { status: "running" }),
    ...Array.from({ length: 9 }, (_, i) => message(9 - i)),
  ];
  const history = recentHistory(tasks, "a", [], "first");
  assert.equal(history.length, 12);
  assert.deepEqual(history[0], { role: "user", content: "Q4" });
  assert.deepEqual(history.at(-1), { role: "assistant", content: "A9" });
  const long = message(14, { result: { answer: "🤖".repeat(4001) } });
  assert.equal(
    recentHistory([long], "a", [], "first")[1].content,
    "🤖".repeat(4000),
  );
});
test("removing, reordering or changing papers or providers cuts off older messages", async () => {
  const doc = message(2, { ids: ["p", "q"] });
  const tasks = [doc, message(1)];
  for (const ids of [[], ["p"], ["q", "p"], ["p", "q", "r"]])
    assert.deepEqual(recentHistory(tasks, "a", ids, "first"), []);
  assert.equal(recentHistory(tasks, "a", doc.ids, "first").length, 2);
  assert.deepEqual(recentHistory(tasks, "a", doc.ids, "other"), []);
  assert.equal(
    recentHistory([message(3), ...tasks], "a", [], "first").length,
    2,
  );
  const key = await providerId({ base: "https://example.test", model: "one" });
  assert.notEqual(
    key,
    await providerId({ base: "https://example.test", model: "two" }),
  );
  assert.notEqual(
    key,
    await providerId({ base: "https://other.test", model: "one" }),
  );
});
test("chat streams survive split UTF-8, drop heartbeats and reject incomplete responses", async () => {
  const parts = [
    { type: "heartbeat" },
    { type: "running", text: "你好🌍" },
    { type: "done", result: { answer: "你好🌍" } },
  ];
  const bytes = new TextEncoder().encode(
    parts.map((x) => JSON.stringify(x)).join("\n"),
  );
  const stream = new ReadableStream({
    start(c) {
      for (const b of bytes) c.enqueue(Uint8Array.of(b));
      c.close();
    },
  });
  const out = [];
  await readEvents(new Response(stream), (event) => out.push(event));
  assert.deepEqual(out, parts.slice(1));
  await assert.rejects(
    readEvents(new Response(JSON.stringify(parts[1])), () => {}),
    /连接中断/,
  );
  await assert.rejects(
    readEvents(new Response('{"error":"denied"}', { status: 403 }), () => {}),
    /denied/,
  );
});

test("folder selection includes descendants once, keeps exclusions and ignores reference-only records", () => {
  const other = { ...local, id: "two", folder: "Reading / Models / Language" };
  const all = [local, other, { ...ref, folder: "Reading" }];
  const groups = new Map(paperGroups(all, "ask"));
  assert.deepEqual(groups.get("Reading"), ["local", "two"]);
  assert.deepEqual(groups.get("Reading / Models / Language"), ["two"]);
  assert.equal(folderLabel([local, other]), "Models");
  assert.deepEqual(toggleGroup(["outside", "two"], groups.get("Reading")), [
    "outside",
    "two",
    "local",
  ]);
  assert.deepEqual(
    toggleGroup(["outside", "two", "local"], groups.get("Reading")),
    ["outside"],
  );
  assert.equal(new Map(paperGroups(all, "citations")).get("Reading").length, 3);
  assert.equal(scopeError("ask", Array(10000).fill(local)), "");
  assert.ok(scopeError("ask", Array(10001).fill(local)));
});
test("presets use HTTPS endpoints, remember per-host model and preserve custom endpoints", () => {
  const list = providers.filter((p) => p.base);
  assert.ok(list.length >= 7);
  assert.equal(new Set(list.map((p) => p.base)).size, list.length);
  for (const p of list) {
    assert.ok(p.base.startsWith("https://") && p.models[0]);
    assert.equal(providerFor(p.base).label, p.label);
    assert.equal(
      defaultsFor(p, [{ base: p.base, model: "saved" }]).model,
      "saved",
    );
    assert.equal(
      defaultsFor(p, [{ base: p.base + ".other", model: "saved" }]).model,
      p.models[0],
    );
  }
  assert.equal(providerFor("https://custom.example/v1").base, "");
});

test("provider marks are distinct bundled SVGs and the custom connector has no brand", () => {
  const list = providers.filter((p) => p.base);
  assert.equal(new Set(list.map((p) => p.logo)).size, list.length);
  for (const p of list) {
    assert.match(p.logo, /^\/art\/providers\/[a-z]+\.svg$/);
    const svg = readFileSync(
      new URL("../public" + p.logo, import.meta.url),
      "utf8",
    );
    assert.match(svg, /^<svg /);
    assert.doesNotMatch(svg, /<script|<image|(?:href|src)=/i);
  }
  assert.equal(providerFor("https://custom.example/v1").logo, undefined);
});
