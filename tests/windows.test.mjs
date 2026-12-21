import test from "node:test";
import assert from "node:assert/strict";
import { openReaderWindow } from "../lib/desktop-bridge.ts";
import { read, write } from "../app/desk/workspace.ts";

function globals(t, properties) {
  for (const [key, value] of Object.entries(properties)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
}
function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test("The Mac bridge receives only a paper id or an empty payload for a new library", (t) => {
  const sent = [];
  const folio = { postMessage: (message) => sent.push(message) };
  globals(t, { window: { webkit: { messageHandlers: { folio } } } });
  openReaderWindow("xlj-3");
  openReaderWindow();
  assert.deepEqual(sent, [
    { v: 1, action: "window.new", payload: { id: "xlj-3" } },
    { v: 1, action: "window.new", payload: {} },
  ]);
});

test("The Windows WebView2 bridge opens native secondary windows too", (t) => {
  const sent = [];
  const webview = { postMessage: (message) => sent.push(message) };
  globals(t, { window: { chrome: { webview } } });
  openReaderWindow("xlj-9");
  openReaderWindow();
  assert.deepEqual(sent, [
    { v: 1, action: "window.new", payload: { id: "xlj-9" } },
    { v: 1, action: "window.new", payload: {} },
  ]);
});

test("Browser fallback keeps the app path and never navigates the source window", (t) => {
  const opened = [];
  const href = "http://127.0.0.1:17400/reader?lang=zh#read/xlj-2";
  const location = { href };
  globals(t, {
    window: { location, open: (...args) => opened.push(args) },
    document: { documentElement: { dataset: {} } },
  });
  openReaderWindow("a/#b");
  openReaderWindow();
  assert.deepEqual(opened, [
    [
      "http://127.0.0.1:17400/reader?lang=zh&window=secondary#read/a%2F%23b",
      "_blank",
      "popup,noopener",
    ],
    [
      "http://127.0.0.1:17400/reader?lang=zh&window=secondary",
      "_blank",
      "popup,noopener",
    ],
  ]);
  assert.equal(location.href, href);
});

test("Secondary windows isolate tabs, layout and focus but share paper data", (t) => {
  const location = { search: "" };
  globals(t, {
    window: { location },
    localStorage: storage(),
    sessionStorage: storage(),
  });
  write("open-tabs", ["a", "b"]);
  write("tab.b", { zoom: 1.15 });
  write("mode.b", "focus");
  location.search = "?window=secondary";
  assert.deepEqual(read("open-tabs", []), []);
  assert.equal(read("mode.b", "read"), "read");
  write("open-tabs", ["b"]);
  write("tab.b", { zoom: 2 });
  write("mode.b", "read");
  write("library", { stars: ["b"] });
  assert.deepEqual(read("tab.b", {}), { zoom: 2 });
  assert.deepEqual(read("open-tabs", []), ["b"]);
  location.search = "";
  assert.deepEqual(read("open-tabs", []), ["a", "b"]);
  assert.deepEqual(read("tab.b", {}), { zoom: 1.15 });
  assert.equal(read("mode.b", "read"), "focus");
  assert.deepEqual(read("library", {}), { stars: ["b"] });
});
