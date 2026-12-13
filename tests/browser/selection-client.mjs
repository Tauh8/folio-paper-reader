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
  inkChecks: 0,
  lifecycleChecks: 0,
  gapChecks: 0,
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
const wait = async (fn, slot, stage = "render") => {
  const t = performance.now();
  while (!fn()) {
    const error = slot.querySelector(".pdf-error");
    if (error) throw Error(error.textContent);
    if (performance.now() - t > 45000) {
      const host = slot.matches(".continuous")
        ? slot
        : slot.querySelector(".continuous");
      const visible = [...(host?.querySelectorAll(".page") ?? [])]
        .filter((el) => {
          const b = el.getBoundingClientRect();
          return b.bottom > 0 && b.top < innerHeight;
        })
        .map((el) => ({
          number: el.dataset.pageNumber,
          canvas: !!el.querySelector("canvas"),
          zoom: el.querySelector(".paper-selection")?.dataset.zoom,
          size: [el.clientWidth, el.clientHeight],
        }));
      throw Object.assign(Error("PDF text layer timeout"), {
        diagnostics: {
          stage,
          visible,
          scroll: host?.scrollTop,
          viewport: [host?.clientWidth, host?.clientHeight],
          visibility: document.visibilityState,
        },
      });
    }
    await new Promise((resume) => {
      const guard = setTimeout(resume, 120);
      requestAnimationFrame(() => {
        clearTimeout(guard);
        resume();
      });
    });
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
function pointerFor(host) {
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

  return fire;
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
  const fire = pointerFor(host);
  host.picked = null;
  const center = () => (bounds.top + bounds.bottom) / 2;
  const scroll = (coords) => {
    if (coords[1] < bounds.top + 5 || coords[1] > bounds.bottom - 5) {
      const t = host.scrollTop;
      host.scrollTop += coords[1] - center();
      start[1] += t - host.scrollTop;
      end[1] += t - host.scrollTop;
      if (coords !== start && coords !== end) coords[1] += t - host.scrollTop;
    }
  };
  scroll(start);
  fire("pointerdown", start);
  // A pointer over the page break must neither omit the last line nor
  // select the next column. Probe both sides even for different widths.
  const boundary = [
    start[0],
    (l1.getBoundingClientRect().bottom + l2.getBoundingClientRect().top) / 2,
  ];
  scroll(boundary);
  for (const x of [0.24, 0.76]) {
    fire("pointermove", [bounds.left + bounds.width * x, boundary[1]]);
    const sel = window.getSelection();
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const node = reverse ? range?.startContainer : range?.endContainer;
    const offset = reverse ? range?.startOffset : range?.endOffset;
    const tail = l1.lastElementChild?.firstChild;
    const head = l2.firstElementChild?.firstChild;
    if (
      !node ||
      !(
        (node === tail && offset === tail.length) ||
        (node === head && offset === 0)
      )
    )
      throw Error(
        "jump at page break (" +
          (reverse ? "reverse" : "forward") +
          ", " +
          x +
          ")",
      );
    all.gapChecks++;
  }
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
      "reflow-" + step,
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
// A real WebKit selection can tint an entire canvas even though the SVG,
// clipboard and anchors are correct. Compare the same unselected pixels
// with and without the native Range, keeping the scroll position fixed.
async function checkInk(host, pair, reverse) {
  const frame = () => new Promise(requestAnimationFrame);
  const second = pair[1].getBoundingClientRect();
  const bounds = host.getBoundingClientRect();
  host.scrollTop += second.top - bounds.top - bounds.height / 2;
  await frame();
  await frame();
  const box = pair[1].getBoundingClientRect();
  const gap = (pair[0].getBoundingClientRect().bottom + box.top) / 2;
  const sel = window.getSelection();
  const canvas = pair[1].querySelector(".canvasWrapper canvas");
  if (
    !canvas ||
    sel.isCollapsed ||
    !sel.getRangeAt(0).intersectsNode(canvas) ||
    pair.some((page) => !page.querySelector(".selection-bands rect"))
  )
    throw Error("cross-page selection not present during pixel comparison");
  const sample = () =>
    new Promise((resume) => {
      window.boundaryProbe = {
        points: [gap, box.top + 8].flatMap((y) =>
          [0.2, 0.5, 0.8].map((x) => [box.left + box.width * x, y]),
        ),
        finish(colors) {
          delete window.boundaryProbe;
          resume(colors);
        },
      };
    });
  const selected = await sample();
  window.getSelection().removeAllRanges();
  await frame();
  await frame();
  const clear = await sample();
  if (pair[1].getBoundingClientRect().top !== box.top)
    throw Error("page moved during pixel comparison");
  const changed = selected.findIndex((c, i) =>
    c.some((channel, j) => Math.abs(channel - clear[i][j]) > 0.035),
  );
  if (changed !== -1)
    throw Error(
      `native tint on ${changed < 3 ? "gap" : "canvas"} (${reverse ? "reverse" : "forward"})`,
    );
  all.inkChecks++;
}
// On the public sample only, hold a page's text analysis while
// leaving the actual canvas and viewport available for a quick release.
async function delayLayer(doc, number) {
  const page = await doc.getPage(number);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const read = page.getOperatorList.bind(page);
  page.getOperatorList = async (...args) => {
    await gate;
    return read(...args);
  };
  return release;
}

async function checkMiddlePage(host, pages, release) {
  const [first, middle, last] = pages;
  const layer = (p) => p.querySelector(".paper-selection");
  const fire = pointerFor(host);
  const center = (page, part) => {
    const r = page.getBoundingClientRect();
    const deltaY =
      r.top +
      r.height * part -
      host.getBoundingClientRect().top -
      host.clientHeight / 2;
    // Like a real scroll, interrupt a pending jump *before* moving. Synthetic
    // wheels don't perform the default scroll, so apply that part ourselves.
    const wheel = new WheelEvent("wheel", {
      deltaY,
      bubbles: true,
      cancelable: true,
    });
    if (!host.dispatchEvent(wheel)) throw Error("Reader blocked wheel scroll");
    host.scrollTop += deltaY;
  };
  const gesture = async (reverse = false) => {
    host.picked = null;
    const order = reverse ? [last, first] : [first, last];
    for (const page of order) {
      const tail = page === first;
      center(page, tail ? 0.85 : 0.15);
      // Allow ResizeObserver and its next-frame correction to run before
      // pointerdown can cancel it. Fail on a lost scroll, not a layer timeout.
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const bounds = page.getBoundingClientRect();
      const viewport = host.getBoundingClientRect();
      if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom)
        throw Error(
          "Scroll reverted before selecting page " +
            page.dataset.pageNumber +
            " at scrollTop " +
            host.scrollTop,
        );
      await wait(
        () => layer(page),
        host,
        "offscreen-" + page.dataset.pageNumber,
      );
      fire(
        page === order[0] ? "pointerdown" : "pointerup",
        point(endpoint(layer(page), tail), tail ? 0.35 : 0.6),
      );
    }
  };
  await gesture();
  if (layer(middle)) throw Error("middle page gate was not held");
  if (host.picked || host.pendingPage !== 5)
    throw Error("partial excerpt skipped a loading middle page");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  if (host.pendingPage || host.picked)
    throw Error("pending selection was not cancelled");
  await gesture(true);
  if (host.picked || host.pendingPage !== 5)
    throw Error("partial reverse excerpt skipped a loading middle page");
  release();
  await wait(() => layer(middle), host, "middle-release");
  const text = host.picked?.text;
  if (
    host.pendingPage ||
    !text ||
    new Set(host.picked.anchors.map((a) => a.page)).size !== 3
  )
    throw Error("middle page missing from released selection");
  await gesture();
  if (host.picked?.text !== text)
    throw Error("late middle page changed the excerpt");
  all.lifecycleChecks++;
}

async function checkLifecycle(host, nav, pages, release) {
  const [first, second, third] = pages;
  const layer = (p) => p.querySelector(".paper-selection");
  const fire = pointerFor(host);
  const mid =
    (host.getBoundingClientRect().top + host.getBoundingClientRect().bottom) /
    2;
  const rect = (p) => p.getBoundingClientRect();
  const center = (y) => (host.scrollTop += y - mid);
  const start = () => {
    host.picked = null;
    const a = endpoint(layer(first), true);
    center(point(a, 0.28)[1]);
    const xy = point(a, 0.28);
    fire("pointerdown", xy);
    return xy;
  };
  const copy = () => {
    const data = new DataTransfer();
    host.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, clipboardData: data }),
    );
    return data.getData("text/plain");
  };
  // A stationary pointer over scrolling paper still describes a drag.
  const xy = start();
  center((rect(first).bottom + rect(second).top) / 2);
  fire("pointerup", xy);
  if (!host.picked || !copy() || host.picked.anchors.some((a) => a.page !== 1))
    throw Error("stationary scroll lost page tail");
  all.lifecycleChecks++;

  start();
  center(rect(third).top + rect(third).height * 0.42);
  const drop = () => [
    rect(third).left + rect(third).width * 0.34,
    rect(third).top + rect(third).height * 0.42,
  ];
  if (layer(third)) throw Error("late target already mounted");
  fire("pointerup", drop());
  if (host.picked) throw Error("partial excerpt before target loaded");
  release();
  await wait(() => layer(third), host, "third-release");
  if (
    !host.picked ||
    !pages.every((_, i) => host.picked.anchors.some((a) => a.page === i + 1))
  )
    throw Error("missing page on late release");
  const late = copy();
  if (!late || host.picked.text !== late) throw Error("late release copy");
  start();
  center(rect(third).top + rect(third).height * 0.42);
  fire("pointerup", drop());
  if (host.picked?.text !== late || copy() !== late)
    throw Error("cold and warm selection differ");
  all.lifecycleChecks++;

  const picked = host.picked;
  nav.current.zoom(1.15);
  const zoomed = (p) => layer(p)?.dataset.zoom === "115";
  await wait(() => zoomed(third), host, "third-zoom");
  const validate = (page) => {
    if (
      copy() !== late ||
      host.picked !== picked ||
      !page.querySelector(".selection-bands rect")
    )
      throw Error("incomplete copy or ink while first page offscreen");
  };
  validate(third);
  center(rect(second).top);
  await wait(() => zoomed(first) && zoomed(second), host, "neighbors-zoom");
  validate(first);
  center(rect(third).top);
  await wait(() => zoomed(third) && zoomed(second), host, "neighbors-zoom");
  validate(third);
  all.lifecycleChecks++;
  window.getSelection().removeAllRanges();
  nav.current.zoom(1);
  await wait(() => layer(third)?.dataset.zoom === "100", host, "third-reset");

  // Return to the selected sentence and close the sidebar. A center-based
  // resize used to push the line back under the toolbar.
  const fraction = picked.anchors[0].rect[1];
  const checkReturn = async (stage, height) => {
    // The layer check may run in the frame just before ResizeObserver.
    // Measure the next painted position without polling for a passing offset.
    await new Promise(requestAnimationFrame);
    const expected = Math.min(72, height * 0.12);
    const actual =
      rect(first).top +
      rect(first).height * fraction -
      rect(host).top -
      host.clientTop;
    const sample = {
      stage,
      height,
      expected,
      actual,
      pageHeight: rect(first).height,
    };
    (all.quoteOffsets ??= []).push(sample);
    if (!Number.isFinite(actual) || Math.abs(actual - expected) > 2)
      throw Error("quote position " + JSON.stringify(sample));
  };
  // PDF.js can replace a text layer again at the previous fit width.
  // Snapshot both nodes immediately before each resize and require a new
  // canvas and layer at the requested width before measuring the quote.
  const surface = () => ({
    text: layer(first),
    canvas: first.querySelector(".canvasWrapper canvas"),
  });
  const refitted = (previous, narrow) =>
    wait(
      () => {
        const { text, canvas } = surface();
        const isNarrow =
          rect(first).width < host.parentElement.clientWidth * 0.8;
        return (
          text?.dataset.zoom === "100" &&
          text !== previous.text &&
          canvas &&
          canvas !== previous.canvas &&
          isNarrow === narrow
        );
      },
      host,
      narrow ? "fit-narrow" : "fit-wide",
    );
  const wide = surface();
  host.style.right = "28%";
  // A horizontal scrollbar can temporarily reduce the height at the jump.
  // Use the original viewport for both checks, even after refitting the page.
  const height = host.clientHeight;
  nav.current.go(1, fraction);
  await refitted(wide, true);
  await checkReturn("return", height);
  const before = surface();
  host.style.right = "";
  await refitted(before, false);
  await checkReturn("widen", height);
  all.lifecycleChecks++;

  // Reproduce a delayed CSS height even on WebKit builds where the page
  // normally fits before the replacement text layer finishes.
  const original = surface();
  const previousHeight = rect(first).height;
  first.style.minHeight = previousHeight + "px";
  host.style.right = "28%";
  const narrowHeight = host.clientHeight;
  try {
    nav.current.go(1, fraction);
    await refitted(original, true);
    if (rect(first).height !== previousHeight)
      throw Error("page height was not held through layer readiness");
  } finally {
    first.style.minHeight = "";
  }
  await wait(
    () => rect(first).height < previousHeight * 0.8,
    host,
    "release-height",
  );
  await checkReturn("delayed fit", narrowHeight);
  const narrow = surface();
  host.style.right = "";
  await refitted(narrow, false);
  await checkReturn("delayed widen", narrowHeight);
  all.lifecycleChecks++;

  // Exercise the proportional inset even on a large desktop.
  host.style.height = "min(520px, 90%)";
  try {
    const compact = host.clientHeight;
    if (compact <= 0 || compact >= 600) throw Error("invalid compact viewport");
    nav.current.go(1, fraction);
    await checkReturn("compact", compact);

    // Hold the first page just out of sync with its viewport at the last
    // jump. The next user scroll must interrupt that outstanding correction.
    first.style.minHeight = rect(first).height + 16 + "px";
    nav.current.go(1, fraction);
  } finally {
    first.style.minHeight = "";
    host.style.height = "";
  }
  all.lifecycleChecks++;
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
      const release = params.has("lifecycle") ? await delayLayer(doc, 3) : null;
      const middle = params.has("lifecycle") ? await delayLayer(doc, 5) : null;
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
              onPendingPage: (n) =>
                (slot.querySelector(".continuous").pendingPage = n),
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
          await wait(() => pageAt(first) && pageAt(second), slot, "mount");
          // PDF.js creates placeholder divs before it has finished applying
          // the initial scale and scroll. Centre the actual boundary only
          // after the first fitted page is ready, just as a reader would.
          if (p === 1 && params.has("lifecycle"))
            await wait(() => layer(pageAt(first), true), slot, "initial-fit");
          const pair = [pageAt(first), pageAt(second)];
          const bounds = host.getBoundingClientRect();
          host.scrollTop +=
            pair[1].getBoundingClientRect().top -
            bounds.top -
            bounds.height / 2;
          await wait(
            () => pair.every((page) => layer(page, true)),
            slot,
            "boundary",
          );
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
            await wait(
              () => pair.every((page) => layer(page, false)),
              slot,
              "original-order",
            );
          }
          const ink =
            params.has("checkInk") &&
            (p === 1 || params.get("checkInk") === "all");
          if (ink && p === 1) {
            nav.current.zoom(0.79);
            await wait(
              () =>
                pair.every((page) => layer(page, !raw)?.dataset.zoom === "79"),
              slot,
              "boundary-zoom",
            );
          }
          const [l1, l2] = pair.map((page) => layer(page, !raw));
          const forward = drag(host, l1, l2, false);
          if (ink) await checkInk(host, pair, false);
          const backward = drag(host, l1, l2, true);
          if (forward !== backward) throw Error("direction changed");
          if (params.has("reflow") && p === 1)
            await reflow(host, nav, pair, backward);
          if (ink) await checkInk(host, pair, true);
          if (release && p === 1)
            await checkLifecycle(
              host,
              nav,
              [...pair, pageAt(3)],
              release,
            ).finally(release);
          if (middle && p === 1)
            await checkMiddlePage(
              host,
              [pageAt(4), pageAt(5), pageAt(6)],
              middle,
            ).finally(middle);
          all.passed++;
        } catch (err) {
          release?.();
          middle?.();
          all.errors.push({
            id,
            p,
            error: err.message,
            diagnostics: err.diagnostics,
          });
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
      length:
        params.has("reflow") || params.has("checkInk")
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
