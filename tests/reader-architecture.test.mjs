import assert from "node:assert/strict";
import test from "node:test";
import { createPageLayouts, pageLayout } from "../app/desk/pageLayout.ts";
import { trackPagePosition } from "../app/desk/pagePosition.ts";
import { createSelectionLayers } from "../app/desk/selectionLayer.ts";
import { detectRegions } from "../app/desk/layoutRegions.ts";
import { uploadPdf } from "../app/desk/libraryApi.ts";
import {
  blank,
  libraryPapers,
  recordVisit,
  removePaper,
} from "../app/desk/data.ts";
import { documentPages, importPdfs } from "../app/desk/pdfDocument.ts";

function scrollingReader() {
  const frames = new Map();
  let next = 0;
  const win = {
    requestAnimationFrame(fn) {
      frames.set(++next, fn);
      return next;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
  };
  function paint() {
    const pending = Array.from(frames.values());
    frames.clear();
    pending.forEach((fn) => fn());
  }
  const host = {
    ownerDocument: { defaultView: win },
    clientTop: 2,
    clientHeight: 818,
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: 40 }),
  };
  const layout = { height: 1122, ready: false, watching: false, updates: 0 };
  const pages = Array.from({ length: 16 }, (_, i) => ({
    get viewport() {
      return { height: layout.fittedHeight ?? layout.height };
    },
    div: {
      isConnected: true,
      style: { getPropertyValue: () => layout.roundY ?? "" },
      getBoundingClientRect() {
        const { height } = layout;
        const top = 42 + i * (height + 10) - host.scrollTop;
        return { top, height, bottom: top + height };
      },
    },
  }));
  const position = trackPagePosition(
    {
      pagesCount: pages.length,
      getPageView: (i) => pages[i],
      set currentPageNumber(n) {
        host.scrollTop = (n - 1) * (layout.height + 10);
      },
      update: () => layout.updates++,
    },
    host,
    () => layout.ready,
    (enabled) => (layout.watching = enabled),
  );
  return { position, host, layout, paint };
}

test("saved page survives late layout until its text layer is ready", () => {
  const { position, host, layout } = scrollingReader();
  position.go(15);
  const saved = host.scrollTop;
  assert.equal(position.accepts(13), false);
  assert.equal(position.accepts(15), true);
  position.beforeZoom(451);
  layout.height = 1343;
  position.align();
  assert.equal(host.scrollTop, saved + 3094);
  assert.equal(layout.watching, true);
  layout.ready = true;
  position.align();
  assert.equal(layout.updates, 1);
  assert.equal(layout.watching, false);
  assert.equal(position.accepts(13), true);
  host.scrollTop -= 400;
  position.align();
  assert.equal(host.scrollTop, saved + 2694);
});

test("return to a quote on the first or an intermediate page after layout changes", () => {
  const { position, host, layout } = scrollingReader();
  position.go(1, 0.75);
  assert.equal(host.scrollTop, Math.round(1122 * 0.75 - 72));
  layout.height = 1344;
  layout.ready = true;
  position.align();
  assert.equal(host.scrollTop, 1344 * 0.75 - 72);
  position.go(4, 0.4);
  assert.equal(host.scrollTop, Math.round(3 * 1354 + 1344 * 0.4 - 72));
  position.go(1);
  assert.equal(host.scrollTop, 0);
});

test("a new text layer can precede the fitted page height on a quote jump", () => {
  const { position, host, layout, paint } = scrollingReader();
  // BERT, last line of the right column on page 1, with the sidebar opening.
  const fraction = 0.8954987551817929;
  layout.height = 1347;
  position.go(1, fraction);
  position.beforeZoom(42 + 72, true);
  layout.fittedHeight = 965.3672;
  layout.ready = true;
  position.align();
  assert.equal(host.scrollTop, 1134);
  assert.equal(layout.watching, true);
  layout.height = 965;
  position.align();
  paint();
  assert.ok(Math.abs(layout.height * fraction - host.scrollTop - 72) < 0.5);
  assert.equal(layout.watching, false);
  host.scrollTop = 500;
  position.align();
  assert.equal(host.scrollTop, 500);
});

test("canvas rounding releases the jump and scrolling cancels a pending fit", () => {
  const { position, host, layout } = scrollingReader();
  layout.height = 960;
  layout.fittedHeight = 965.3672;
  layout.roundY = "8px";
  layout.ready = true;
  position.go(1, 0.75);
  assert.equal(layout.watching, false);
  layout.fittedHeight = 1347.02;
  position.go(1, 0.9);
  assert.equal(layout.watching, true);
  position.cancel();
  host.scrollTop = 133;
  layout.height = 1344;
  position.align();
  assert.equal(layout.watching, false);
  assert.equal(host.scrollTop, 133);
});

test("sidebar reflow survives a late scroll reset but yields to new input", () => {
  const { position, host, layout, paint } = scrollingReader();
  layout.height = 965;
  layout.ready = true;
  host.scrollTop = 792;
  position.beforeZoom(42 + 72, true);
  layout.height = 1347;
  position.align();
  const corrected = host.scrollTop;
  assert.equal(corrected, 1134);
  host.scrollTop = 792;
  paint();
  assert.equal(host.scrollTop, corrected);
  assert.equal(layout.watching, false);
  position.beforeZoom(42 + 72, true);
  layout.height = 965;
  position.align();
  assert.equal(layout.watching, true);
  position.cancel();
  host.scrollTop = 121;
  paint();
  assert.equal(host.scrollTop, 121);
});

test("resizing a sidebar preserves a visible quote and the return-to-excerpt position", () => {
  const { position, host, layout } = scrollingReader();
  host.getBoundingClientRect = () => ({ top: 40, left: 12, width: 986 });
  let line;
  host.querySelector = () => line;
  layout.ready = true;
  position.go(1, 0.82);
  assert.deepEqual(position.resizeOrigin(), [505, 114]);
  position.beforeZoom(position.resizeOrigin()[1]);
  layout.height = 1570;
  position.align();
  assert.ok(Math.abs(1570 * 0.82 - host.scrollTop - 72) < 1);
  line = { getBoundingClientRect: () => ({ top: 235, bottom: 248 }) };
  assert.deepEqual(position.resizeOrigin(), [505, 235]);
  line = { getBoundingClientRect: () => ({ top: -15, bottom: -2 }) };
  assert.deepEqual(position.resizeOrigin(), [505, 114]);
});

test("manual navigation and a new jump release the old position", () => {
  const { position, host, layout } = scrollingReader();
  position.go(15);
  position.cancel();
  host.scrollTop = 92;
  layout.height = 1343;
  position.align();
  assert.equal(host.scrollTop, 92);
  position.go(10);
  position.go(1);
  position.align();
  assert.equal(layout.watching, false);
  assert.equal(host.scrollTop, 0);
  assert.equal(layout.updates, 0);
});

test("zoom preserves the origin within a page and the spacing in a gap", () => {
  const { position, host, layout } = scrollingReader();
  host.scrollTop = 14 * (1122 + 10) + 561 - 200;
  position.beforeZoom(42 + 200);
  layout.height = 1680;
  position.align();
  assert.equal(host.scrollTop, 14 * (1680 + 10) + 840 - 200);
  position.cancel();
  host.scrollTop = 14 * (1680 + 10) - 5 - 100;
  position.beforeZoom(42 + 100);
  layout.height = 1122;
  layout.ready = true;
  position.align();
  assert.equal(host.scrollTop, 14 * (1122 + 10) - 5 - 100);
  assert.equal(layout.watching, false);
});

test("fractional zoom steps do not accumulate whole-pixel scroll rounding", () => {
  const { position, host, layout } = scrollingReader();
  let scroll = 14 * (1122 + 10) + 8;
  Object.defineProperty(host, "scrollTop", {
    get: () => scroll,
    set: (value) => (scroll = Math.floor(value)),
  });
  const offset = 350;
  const fraction = (offset + 8) / layout.height;
  for (let i = 0; i < 96; i++) {
    layout.ready = false;
    position.beforeZoom(42 + offset);
    layout.height = 1122 + 23 * (16 - Math.abs(((i + 1) % 32) - 16));
    position.align();
    layout.ready = true;
    position.align();
    const y = 14 * (layout.height + 10) + layout.height * fraction - scroll;
    assert.ok(Math.abs(y - offset) <= 0.5);
  }
  assert.equal(scroll, 14 * (1122 + 10) + 8);
});

test("a moving pinch center follows the page until the reader scrolls", () => {
  const { position, host, layout } = scrollingReader();
  layout.ready = true;
  host.scrollTop = 100;
  position.beforeZoom(42 + 250);
  layout.height = 1300;
  position.align();
  position.beforeZoom(42 + 275);
  layout.height = 1673;
  position.align();
  assert.equal(
    host.scrollTop,
    Math.round((350 / 1122 + 25 / 1300) * 1673 - 275),
  );
  host.scrollTop = 215;
  position.beforeZoom(42 + 275);
  layout.height = 936;
  position.align();
  assert.equal(host.scrollTop, Math.round((490 / 1673) * 936 - 275));
});

function page(n) {
  const line = (str, y) => ({
    str,
    width: 210,
    height: 10,
    fontName: "body",
    transform: [10, 0, 0, 10, 50, 792 - y],
  });
  return {
    pageNumber: n,
    reads: 0,
    getViewport: () => ({
      width: 612,
      height: 792,
      transform: [1, 0, 0, -1, 0, 792],
    }),
    async getTextContent() {
      this.reads++;
      return {
        items: [
          line("Second line of body text", 160),
          line("Journal " + n, 36),
          line("First line of body text", 140),
        ],
        styles: {},
      };
    },
  };
}

function layouts(t, count, signal = new AbortController().signal) {
  const pages = Array.from({ length: count }, (_, i) => page(i + 1));
  const doc = { numPages: count, getPage: async (n) => pages[n - 1] };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(pages.map(() => [])),
  );
  return {
    pages,
    read: createPageLayouts(
      doc,
      "sample",
      "/local-library/papers/1.pdf",
      signal,
    ),
  };
}

test("header sampling, simultaneous renders and mode changes share one immutable page read", async (t) => {
  const { pages, read } = layouts(t, 2);
  const [raw, smart, again] = await Promise.all([
    read(pages[0], {}, false),
    read(pages[0], {}, true),
    read(pages[0], {}, true),
  ]);
  const second = await read(pages[1], {}, true);
  assert.deepEqual(
    pages.map((p) => p.reads),
    [1, 1],
  );
  assert.equal(smart.order, again.order);
  assert.deepEqual(
    smart.order.map((a) => a.item.str),
    ["First line of body text", "Second line of body text"],
  );
  assert.deepEqual(
    second.order.map((a) => a.item.str),
    smart.order.map((a) => a.item.str),
  );
  assert.deepEqual(
    raw.order.map((a) => a.index),
    [0, 1, 2],
  );
  assert.deepEqual(
    (await read(pages[0], {}, false)).order.map((a) => a.index),
    [0, 1, 2],
  );
});

test("subset repair never mutates the embedded text used by other consumers", async () => {
  const p = page(1),
    text = await p.getTextContent();
  const original = Object.freeze({ ...text.items[0], str: "!ndings" });
  p.getTextContent = async () => ({
    items: Object.freeze([original]),
    styles: {},
  });
  p.commonObjs = {
    has: () => true,
    get: () => ({ differences: Object.assign([], { 33: "f_i" }) }),
  };
  const result = await pageLayout(p);
  assert.equal(result.order[0].item.str, "findings");
  assert.equal(original.str, "!ndings");
});

test("a rejected page can be retried, recent pages survive eviction, closing stops new reads", async (t) => {
  const ctrl = new AbortController();
  const { pages, read } = layouts(t, 20, ctrl.signal);
  const p = pages[0];
  const original = p.getTextContent;
  p.getTextContent = async () => {
    throw Error("read failed");
  };
  await assert.rejects(read(p, {}, false), /read failed/);
  p.getTextContent = original;
  for (const item of pages) await read(item, {}, false);
  await read(pages.at(-1), {}, false);
  await read(p, {}, false);
  assert.equal(p.reads, 2);
  assert.equal(pages.at(-1).reads, 1);
  ctrl.abort();
  await assert.rejects(read(p, {}, true), { name: "AbortError" });
  assert.equal(p.reads, 2);
});

test("old text layers cannot replace a restored mode or survive a zoom or unmount", async (t) => {
  const ctrl = new AbortController();
  let canvas = { isConnected: true };
  let visible = null;
  const slot = {
    contains: (el) => el === canvas,
    querySelector: (selector) =>
      selector === ".paper-selection"
        ? visible
        : selector === ".canvasWrapper canvas"
          ? canvas
          : null,
    appendChild: (el) => {
      visible = el;
      el.isConnected = true;
    },
  };
  const view = { div: slot, pdfPage: page(1), scale: 1 };
  const doc = {
    createElement: () => ({
      dataset: {},
      replaceChildren() {},
      remove() {
        visible = null;
      },
      getBoundingClientRect: () => ({ width: 612 }),
    }),
    createDocumentFragment: () => ({}),
  };
  globalThis.document = doc;
  t.after(() => {
    delete globalThis.document;
  });
  let wait;
  class TextLayer {
    textDivs = [];
    render() {
      return wait?.promise;
    }
  }
  const read = async () => ({
    width: 612,
    height: 792,
    regions: [],
    order: [],
    recognized: false,
  });
  const captured = [];
  const layers = createSelectionLayers({ TextLayer }, read, ctrl.signal, () => {
    captured.push(visible);
  });
  await layers.render(view, true, 100);
  const first = visible;
  canvas = { isConnected: true };
  await layers.render(view, true, 100);
  assert.notEqual(visible, first);
  assert.deepEqual(captured, [first]);
  await layers.render(view, false, 100);
  await layers.render(view, true, 100);
  assert.deepEqual(captured, [first]);
  const original = visible;
  assert.equal(original.dataset.smart, "true");
  assert.equal(layers.status(view, false), null);
  // The toolbar percentage stays fixed when the reader panel changes width.
  // A surviving DOM layer is still stale until its exact scale and canvas match.
  assert.equal(layers.status(view, true).mode, "empty");
  view.scale = 0.83;
  assert.equal(layers.status(view, true), null);
  view.scale = 1;
  const initialCanvas = canvas;
  canvas = { isConnected: true };
  assert.equal(layers.status(view, true), null);
  canvas = initialCanvas;
  canvas.isConnected = false;
  assert.equal(layers.status(view, true), null);
  canvas.isConnected = true;
  assert.equal(layers.status(view, true).mode, "empty");
  for (const invalidate of [
    () => layers.render(view, true, 100),
    () => {
      view.scale = 1.25;
    },
    () => ctrl.abort(),
  ]) {
    wait = Promise.withResolvers();
    const pending = layers.render(view, false, 100);
    await Promise.resolve();
    await invalidate();
    wait.resolve();
    await pending;
    assert.equal(visible, original);
  }
});

test("optional layout worker failure does not prevent selecting embedded text", async (t) => {
  globalThis.Worker = class {
    constructor() {
      throw Error("unavailable");
    }
  };
  t.after(() => {
    delete globalThis.Worker;
  });
  assert.deepEqual(await detectRegions({}, new AbortController().signal), []);
});

test("imports preserve the binary PDF, encoded library identifier and cancellation signal", async (t) => {
  const file = new File(["%PDF"], "paper.pdf");
  const signal = new AbortController().signal;
  const send = t.mock.method(globalThis, "fetch", async () => new Response());
  await uploadPdf("a/b #", file, signal);
  const [path, options] = send.mock.calls[0].arguments;
  assert.equal(path, "/api/library/papers/a%2Fb%20%23/import");
  assert.equal(options.method, "POST");
  assert.equal(options.headers["X-Reader-Action"], "1");
  assert.equal(options.headers["Content-Type"], "application/pdf");
  assert.equal(options.body, file);
  assert.equal(options.signal, signal);
  const tooLarge = { size: 256 * 1024 ** 2 + 1 };
  const { items, failed } = await importPdfs([tooLarge], "", true);
  assert.deepEqual(items, []);
  assert.deepEqual(failed, [{ file: tooLarge, reason: "文件超过 256 MB" }]);
  assert.equal(send.mock.callCount(), 1);
});

test("interleaved PDFs validate against their own length and restore the shared PDF.js count synchronously", async () => {
  const mapper = { pagesNumber: 4, hasBeenAltered: () => false };
  const makeDoc = (numPages) =>
    documentPages(
      {
        numPages,
        getPage(n) {
          if (n < 1 || n > mapper.pagesNumber)
            throw Error("Invalid page request");
          return Promise.resolve(n);
        },
      },
      mapper,
    );
  const long = makeDoc(16),
    short = makeDoc(4);
  const last = long.getPage(16);
  assert.equal(mapper.pagesNumber, 4);
  assert.equal(await last, 16);
  mapper.pagesNumber = 16;
  assert.throws(() => short.getPage(5), /Invalid page/);
  assert.equal(mapper.pagesNumber, 16);
  mapper.pagesNumber = 0;
  assert.deepEqual(
    await Promise.all([long.getPage(16), short.getPage(4)]),
    [16, 4],
  );
  assert.equal(mapper.pagesNumber, 0);
});

test("catalog refresh does not duplicate local imports or restore removed records", () => {
  const added = { id: "a", title: "Local title", folder: "Inbox" };
  const catalog = [
    { ...added, title: "Server title" },
    { id: "b", folder: "Library" },
  ];
  const before = {
    ...blank,
    added: [added],
    moved: { a: "Research" },
    stars: ["a"],
  };
  const visited = recordVisit(recordVisit(before, "a", 12), "a");
  assert.equal(visited.visits.a.page, 12);
  assert.deepEqual(libraryPapers(visited, catalog), [
    { ...added, folder: "Research" },
    catalog[1],
  ]);
  const removed = removePaper(visited, "a");
  assert.deepEqual(libraryPapers(removed, catalog), [catalog[1]]);
  assert.deepEqual(removed.visits, {});
  assert.deepEqual(removed.stars, []);
  assert.deepEqual(removed.moved, {});
  assert.equal(recordVisit(removed, "a", 13), removed);
  assert.deepEqual(removePaper(removed, "a"), removed);
  assert.equal(added.folder, "Inbox");
  assert.equal(visited.visits.a.page, 12);
});
