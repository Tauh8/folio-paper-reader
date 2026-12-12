import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import PdfPage from "../../app/desk/PdfPage";
import { parsePdf } from "../../app/desk/pdfDocument";

// Run against the real viewer and text layer, without the translation panel.
const status = document.getElementById("summary");
const all = (window.results = {
  docs: [],
  errors: [],
  total: 0,
  passed: 0,
  raw: [],
  ocr: [],
  reflows: 0,
  done: false,
});
function update() {
  const progress = all.docs.length + " / " + all.expectedDocs + " 份";
  const coverage = all.passed + " / " + all.total + " 个跨页边界";
  status.textContent = [
    "Folio",
    progress,
    coverage,
    "异常 " + all.errors.length,
    all.done ? "完成" : "验证中",
  ].join("  ·  ");
}
const wait = async (fn, slot) => {
  const t = performance.now();
  while (!fn()) {
    const error = slot.querySelector(".pdf-error");
    if (error) throw Error(error.textContent);
    if (performance.now() - t > 45000) throw Error("PDF text layer timeout");
    await new Promise(requestAnimationFrame);
  }
};
const point = (el, fraction) => {
  const r = el.getBoundingClientRect();
  return [r.left + r.width * fraction, r.top + r.height * 0.53];
};
function endpoint(layer, from) {
  const list = Array.from(layer.children);
  if (from) list.reverse();
  return (
    list.find(
      (e) =>
        !e.dataset.rotated &&
        /[\p{L}\p{N}]{3}/u.test(e.textContent) &&
        e.getBoundingClientRect().width > 35,
    ) || list.find((e) => e.getBoundingClientRect().width > 2)
  );
}
function drag(host, l1, l2, reverse) {
  const a = endpoint(l1, true),
    b = endpoint(l2, false);
  if (!a || !b) throw Error("no endpoints");
  const from = point(a, 0.23),
    to = point(b, 0.79);
  const bounds = host.getBoundingClientRect();
  const before = host.scrollTop;
  host.scrollTop += (from[1] + to[1] - bounds.top - bounds.bottom) / 2;
  const shift = before - host.scrollTop;
  from[1] += shift;
  to[1] += shift;
  const [start, end] = reverse ? [to, from] : [from, to];
  const fire = (name, [x, y]) => {
    const el = document.elementFromPoint(x, y);
    if (!el || !host.contains(el))
      throw Error(
        "Unexpected pointer target " +
          el?.tagName +
          "#" +
          el?.id +
          "." +
          el?.className,
      );
    el.dispatchEvent(
      new PointerEvent(name, {
        bubbles: true,
        cancelable: true,
        pointerType: "mouse",
        pointerId: 1,
        button: 0,
        buttons: name === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  };
  host.picked = null;
  const center = () => (bounds.top + bounds.bottom) / 2;
  const scroll = (coords) => {
    if (coords[1] < bounds.top + 5 || coords[1] > bounds.bottom - 5) {
      const t = host.scrollTop;
      host.scrollTop += coords[1] - center();
      start[1] += t - host.scrollTop;
      end[1] += t - host.scrollTop;
    }
  };
  scroll(start);
  fire("pointerdown", start);
  fire("pointermove", [start[0], center()]);
  scroll(end);
  fire("pointermove", end);
  fire("pointerup", end);
  const sel = window.getSelection(),
    data = new DataTransfer(),
    out = host.picked;
  host.dispatchEvent(
    new ClipboardEvent("copy", { bubbles: true, clipboardData: data }),
  );
  const text = data.getData("text/plain");
  if (!out || !text || text !== out.text || sel.isCollapsed)
    throw Error("empty or inconsistent copy");
  const range = sel.getRangeAt(0);
  if (
    range.startContainer !== a.firstChild ||
    range.endContainer !== b.firstChild
  )
    throw Error(
      "incorrect endpoint " +
        (range.startContainer === a.firstChild ? "end" : "start"),
    );
  for (const l of [l1, l2]) {
    const page = l.parentElement,
      rects = Array.from(page.querySelectorAll(".selection-bands rect"));
    if (!rects.length) throw Error("missing bands");
    for (const r of rects) {
      const view = r.ownerSVGElement.viewBox.baseVal;
      const [x, y, w, h] = ["x", "y", "width", "height"].map(
        (k, i) =>
          Number(r.getAttribute(k)) / (i % 2 ? view.height : view.width),
      );
      if (!(
        w > 0 &&
        h > 0 &&
        x >= 0 &&
        y >= 0 &&
        x + w <= 1.00001 &&
        y + h <= 1.00001
      ))
        throw Error("invalid band");
    }
    if (!out.anchors.some((x) => x.page === +page.dataset.pageNumber))
      throw Error("missing anchor");
  }
  return text;
}
// A resize changes the actual PDF scale even when the toolbar still says 100%.
// Both endpoint layers must have finished rebuilding before checking the copy.
async function reflow(host, nav, pair, text) {
  const picked = host.picked;
  const endpoints = () => {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const index = (node, page) =>
      page.contains(node) && node.parentElement?.dataset.sourceIndex;
    return JSON.stringify([
      index(range.startContainer, pair[0]),
      range.startOffset,
      index(range.endContainer, pair[1]),
      range.endOffset,
    ]);
  };
  const original = endpoints();
  if (!original) throw Error("missing cross-page endpoints before reflow");
  const layers = () =>
    pair.map((page) => page.querySelector(".paper-selection"));
  for (const step of ["zoom-in", "narrow", "widen", "reset"]) {
    const before = layers();
    if (step === "narrow" || step === "widen")
      host.style.right = step === "narrow" ? "17%" : "";
    else nav.current.zoom(step === "zoom-in" ? 1.15 : 1);
    await wait(
      () => layers().every((layer, n) => layer && layer !== before[n]),
      host.parentElement,
    );
    const data = new DataTransfer();
    host.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, clipboardData: data }),
    );
    if (picked !== host.picked || data.getData("text/plain") !== text)
      throw Error("cross-page copy changed after " + step);
    if (endpoints() !== original)
      throw Error("cross-page endpoints changed after " + step);
    if (pair.some((page) => !page.querySelector(".selection-bands rect")))
      throw Error("cross-page paint lost after " + step);
    all.reflows++;
  }
}
async function run(queue) {
  const slot = document.createElement("section");
  slot.className = "native";
  document.getElementById("root").appendChild(slot);
  const root = createRoot(slot);
  while (queue.length) {
    const id = queue.shift(),
      pid = "xlj-" + id,
      pdfUrl = "/local-library/papers/" + id + ".pdf",
      nav = { current: null };
    let doc,
      p = 0,
      raw = false;
    try {
      const response = await fetch(pdfUrl);
      if (!response.ok) throw Error("Missing PDF " + id);
      doc = await parsePdf(await response.blob());
      const render = (smart) =>
        flushSync(() =>
          root.render(
            createElement(PdfPage, {
              pid,
              pdfUrl,
              doc,
              navigation: nav,
              start: 1,
              pan: false,
              smart,
              onSelection: (e) =>
                (slot.querySelector(".continuous").picked = e),
              onPage: () => {},
              onZoom: () => {},
              onLayout: () => {},
            }),
          ),
        );
      render(true);
      const host = slot.querySelector(".continuous");
      // Resolve the two live page containers after any layout change. A
      // snapshot taken at document load need not describe a later viewport.
      const pageAt = (n) =>
        host.querySelector('.pdfViewer > .page[data-page-number="' + n + '"]');
      const layer = (page, smart) =>
        page.querySelector(
          '.paper-selection[data-zoom][data-smart="' + smart + '"]',
        );
      for (p = 1; p < doc.numPages; p++) {
        all.total++;
        try {
          if (raw) {
            render(true);
            raw = false;
          }
          const first = p,
            second = p + 1;
          await wait(() => pageAt(first) && pageAt(second), slot);
          const pair = [pageAt(first), pageAt(second)];
          const bounds = host.getBoundingClientRect();
          host.scrollTop +=
            pair[1].getBoundingClientRect().top -
            bounds.top -
            bounds.height / 2;
          await wait(() => pair.every((page) => layer(page, true)), slot);
          if (pair[0] !== pageAt(first) || pair[1] !== pageAt(second))
            throw Error("page replaced while waiting for text");
          for (const page of pair)
            if (
              page.querySelector('[data-excerpt-font^="FolioOCR"]') &&
              !all.ocr.includes(id + "-" + page.dataset.pageNumber)
            )
              all.ocr.push(id + "-" + page.dataset.pageNumber);
          // A figure-only page has no body endpoint. Record this mode
          // separately so raw fallback never counts as smart selection.
          if (
            pair.some(
              (page) => !page.querySelector(".paper-selection [data-line]"),
            )
          ) {
            raw = true;
            all.raw.push([id, p]);
            render(false);
            await wait(() => pair.every((page) => layer(page, false)), slot);
          }
          const [l1, l2] = pair.map((page) => layer(page, !raw));
          const forward = drag(host, l1, l2, false),
            backward = drag(host, l1, l2, true);
          if (forward !== backward) throw Error("direction changed");
          if (params.has("reflow") && p === 1)
            await reflow(host, nav, pair, backward);
          all.passed++;
        } catch (err) {
          all.errors.push({ id, p, error: err.message });
          if (err.message.includes("timeout")) break;
        } finally {
          window.getSelection()?.removeAllRanges();
        }
        update();
      }
      all.docs.push([id, doc.numPages]);
    } catch (e) {
      all.errors.push({ id, p, error: e.message });
    } finally {
      flushSync(() => root.render(null));
      await doc?.destroy();
      update();
    }
  }
}
const ids = await (await fetch("/manifest")).json();
const params = new URLSearchParams(location.search);
const requested = params.get("ids")?.split(",");
const active = requested ?? ids;
const missing = active.filter((id) => !ids.includes(id));
if (missing.length) throw Error("Unknown PDF ids: " + missing.join(", "));
all.expectedDocs = active.length;
await Promise.all(
  Array.from(
    {
      length: params.has("reflow")
        ? 1
        : Math.min(3, Math.max(1, Number(params.get("lanes")) || 1)),
    },
    () => run(active),
  ),
);
all.done = true;
update();
if (all.errors.length) console.table(all.errors);
console.log(JSON.stringify(all));
