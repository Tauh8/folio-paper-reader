// Local deterministic replay. PDFium supplies both the text and pointer
// positions. Never look for the endpoints in the filtered viewer layer.
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import PdfPage from "../../app/desk/PdfPage";
import { parsePdf } from "../../app/desk/pdfDocument";

const params = new URLSearchParams(location.search);
const manifest = await (await fetch("/manifest")).json();
const selection = params.get("ids")?.split(",");
const cases = manifest.cases.filter((item, i) =>
  selection
    ? selection.includes(item.id)
    : i >= Number(params.get("start") || 0) &&
      i < Number(params.get("end") || Infinity),
);
const all = (window.results = {
  expected: cases.length,
  reports: [],
  failures: 0,
  done: false,
});
const debug = (window.discrepancies = {});
const status = document.querySelector("#summary");
function update() {
  status.textContent =
    "Folio · 疑难划词 · " +
    all.reports.length +
    " / " +
    all.expected +
    " 份   ·   待核对 " +
    all.failures +
    "   ·   " +
    (all.done ? "完成" : "验证中");
}
const flat = (text) => text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");
const wait = async (test, slot) => {
  const start = performance.now();
  while (!test()) {
    const error = slot.querySelector(".pdf-error");
    if (error) throw Error(error.textContent);
    if (performance.now() - start > 30000) throw Error("text layer timeout");
    await new Promise(requestAnimationFrame);
  }
};
function endpoints(spec, layer) {
  const { width, height, lines, margin } = spec;
  const box = layer.getBoundingClientRect();
  return [lines[0], lines.at(-1)].map(([x, y, r, h], index) => [
    box.left +
      (box.width * (index ? r + h * margin[1] : x - h * margin[0])) / width,
    box.top + (box.height * (y - 0.34 * h)) / height,
  ]);
}
// Keep the preceding page boxes at their old heights for one frame. This
// reproduces delayed WebKit layout even on machines that fit immediately.
function deferPrecedingPages(page, previousHeight) {
  const previous = [...page.parentElement.children].slice(
    0,
    Number(page.dataset.pageNumber) - 1,
  );
  const heights = previous.map((el) => previousHeight ?? el.offsetHeight);
  previous.forEach((el, i) => (el.style.maxHeight = heights[i] + "px"));
  // Safari can take another frame to apply PDF.js's fitted dimensions.
  // Measure through layer readiness, not just the instant we remove the cap.
  const before = page.offsetTop;
  requestAnimationFrame(() => {
    for (const el of previous) el.style.removeProperty("max-height");
  });
  return before;
}
function deferPageFit(slot, spec, record) {
  let started = false;
  return (n) => {
    if (started || n !== spec.page) return;
    started = true;
    record.unfittedTop = deferPrecedingPages(
      slot.querySelector('.page[data-page-number="' + n + '"]'),
      Math.floor(spec.height),
    );
  };
}
function pointer(host, type, [x, y], pointerId = 1, buttons = 1) {
  const target = document.elementFromPoint(x, y);
  if (!target || !host.contains(target)) {
    const { left, top, width, height } = host.getBoundingClientRect();
    throw Object.assign(Error("offscreen " + type), {
      hit: { x, y, left, top, width, height, target: target?.tagName },
    });
  }
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType: "mouse",
      button: 0,
      buttons: type === "pointerup" || type === "pointercancel" ? 0 : buttons,
      clientX: x,
      clientY: y,
    }),
  );
}
function copy(host) {
  const data = new DataTransfer();
  host.dispatchEvent(
    new ClipboardEvent("copy", { bubbles: true, clipboardData: data }),
  );
  return data.getData("text/plain");
}

// Use the PDF's glyph edges, independent of the invisible browser text.
function checkWord(host, layer, spec) {
  const { word, start, end, innerStart, innerEnd, y } = spec.wordProbe;
  const box = layer.getBoundingClientRect();
  const point = (x) => [
    box.left + (box.width * x) / spec.width,
    box.top + (box.height * y) / spec.height,
  ];
  const issues = [];
  const verify = (name, expected, left, right) => {
    const value = copy(host);
    if (value.normalize("NFKC").trim() !== expected)
      issues.push(name + "-text");
    if (!host.picked?.anchors?.length || host.picked.text !== value)
      issues.push(name + "-excerpt");
    const [x, y] = point((left + right) / 2);
    const bands = layer.parentElement.querySelectorAll(".selection-bands rect");
    if (
      !Array.from(bands).some((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom
        );
      })
    )
      issues.push(name + "-paint");
  };
  const [clientX, clientY] = point((start + end) / 2);
  const target = document.elementFromPoint(clientX, clientY);
  if (!host.contains(target)) throw Error("word offscreen");
  host.picked = null;
  target.dispatchEvent(
    new MouseEvent("dblclick", {
      clientX,
      clientY,
      bubbles: true,
      cancelable: true,
      button: 0,
      detail: 2,
    }),
  );
  verify("double", word, start, end);
  for (const [label, value, left, right] of [
    ["word", word, start, end],
    ["inner", word.slice(1, -1), innerStart, innerEnd],
  ]) {
    for (const reverse of [false, true]) {
      host.picked = null;
      pointer(host, "pointerdown", point(reverse ? right : left));
      pointer(host, "pointermove", point((left + right) / 2));
      pointer(host, "pointermove", point(reverse ? left : right));
      pointer(host, "pointerup", point(reverse ? left : right));
      verify(label + (reverse ? "-reverse" : "-forward"), value, left, right);
    }
  }
  return issues;
}
// In the desktop pixel test the entire abstract is on screen. Move it
// between trials to avoid sampling identical pixel rows at every release.
async function replayGesture(host, layer, spec, original, turn) {
  const frame = () => new Promise(requestAnimationFrame);
  const box = host.getBoundingClientRect();
  const middle = (box.top + box.bottom) / 2 + ((turn * 53) % 193) - 96;
  const initial = endpoints(spec, layer);
  host.scrollTop += (initial[0][1] + initial[1][1]) / 2 - middle;
  await frame();
  const [a, b] = endpoints(spec, layer);
  const fire = (type, part) => {
    const f = turn % 2 ? 1 - part : part;
    pointer(
      host,
      type,
      [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])],
      turn + 11,
    );
  };
  host.picked = null;
  fire("pointerdown", 0);
  // The first profile intentionally gets no move before pointerup.
  switch (Math.floor(turn / 2) % 5) {
    case 1:
      fire("pointermove", 0.35);
      await frame();
      fire("pointermove", 1);
      break;
    case 2:
      for (let n = 1; n <= spec.lines.length; n++) {
        fire("pointermove", n / spec.lines.length);
        if (n % 3 === 0) await frame();
      }
      break;
    case 3:
      for (const f of [0.4, 0.8, 0.32, 0.27, 0.36, 0.33, 0.97, 1]) {
        fire("pointermove", f);
        await frame();
      }
      break;
    case 4:
      for (let n = 1; n < 40; n++) fire("pointermove", n / 40);
  }
  fire("pointerup", 1);
  await frame();
  await frame();
  if (
    !host.picked ||
    host.picked.text !== original.text ||
    copy(host) !== original.text ||
    host.picked.anchors.length !== original.anchors
  )
    throw Error("gesture changed copy or anchors at trial " + (turn + 1));
}
function drag(host, layer, spec, reverse, gesture = "normal") {
  const bounds = host.getBoundingClientRect(),
    center = (bounds.top + bounds.bottom) / 2;
  const [a, b] = endpoints(spec, layer);
  host.scrollTop += (a[1] + b[1]) / 2 - center;
  const point = (index) => {
    const [x, y] = endpoints(spec, layer)[index];
    if (y < bounds.top + 6 || y > bounds.bottom - 6)
      host.scrollTop += y - center;
    if (x < bounds.left + 6 || x > bounds.right - 10)
      host.scrollLeft += x - (bounds.left + bounds.right) / 2;
    return endpoints(spec, layer)[index];
  };
  host.picked = null;
  const from = point(+reverse);
  const mask = gesture === "zero-mask" ? 0 : 1;
  pointer(host, "pointerdown", from, 1, mask);
  if (gesture !== "flick")
    pointer(host, "pointermove", [from[0], center], 1, mask);
  if (gesture === "interrupted") {
    for (const stop of ["pointercancel", "blur", "lost-button"]) {
      if (stop === "blur") window.dispatchEvent(new Event("blur"));
      else if (stop === "lost-button") pointer(host, "pointermove", from, 1, 0);
      else pointer(host, "pointercancel", from);
      pointer(host, "pointerup", [from[0], center]);
      if (host.picked || host.classList.contains("selecting-text"))
        throw Error("stale pointer after " + stop);
      pointer(host, "pointerdown", from);
      pointer(host, "pointermove", [from[0], center]);
    }
    pointer(host, "pointermove", [from[0], center], 2);
    pointer(host, "pointerup", [from[0], center], 2);
    if (host.picked) throw Error("mixed pointers");
  }
  const to = point(+!reverse);
  if (gesture !== "flick") pointer(host, "pointermove", to, 1, mask);
  pointer(host, "pointerup", to);
  const text = copy(host);
  const picked = host.picked;
  const box = layer.getBoundingClientRect();
  const bands = Array.from(
    layer.parentElement.querySelectorAll(".selection-bands rect"),
    (el) => {
      const b = el.getBoundingClientRect();
      return [
        (b.left - box.left) / box.width,
        (b.top - box.top) / box.height,
        (b.right - box.left) / box.width,
        (b.bottom - box.top) / box.height,
      ];
    },
  );
  const problems = [];
  if (!picked || !text || window.getSelection().isCollapsed)
    problems.push("empty");
  if (text !== picked?.text) problems.push("clipboard");
  if (flat(text) !== flat((picked?.runs || []).map((r) => r.text).join("")))
    problems.push("excerpt");
  if (
    bands.some(
      ([x, y, r, b]) =>
        !(
          x >= -0.00001 &&
          y >= -0.00001 &&
          r <= 1.00001 &&
          b <= 1.00001 &&
          r > x &&
          b > y
        ),
    )
  )
    problems.push("geometry");
  const anchors = picked?.anchors || [];
  const missing = [],
    missingAnchors = [],
    wrong = [];
  for (const [
    i,
    [x, y, right, h, t, l = x, r = right],
  ] of spec.lines.entries()) {
    const baseline = (y - h * 0.34) / spec.height;
    const matches = ([x1, y1, x2, y2]) =>
      y1 <= baseline &&
      baseline <= y2 &&
      x1 < r / spec.width &&
      x2 > l / spec.width;
    const pieces = bands.filter(matches);
    const probes = [0.07, 0.33, 0.5, 0.67, 0.93];
    if (
      [
        [x, right],
        [l, r],
      ].some(([from, to]) =>
        probes.some((f) => {
          const sample = (from + f * (to - from)) / spec.width;
          return !pieces.some(([a, , b]) => a <= sample && b >= sample);
        }),
      )
    )
      missing.push(i + 1);
    const row = anchors.filter((a) => a.page === spec.page && matches(a.rect));
    if (!row.length) missingAnchors.push(i + 1);
    if (flat(row.map((a) => a.text).join("")) !== flat(t)) wrong.push(i + 1);
  }
  if (missing.length) problems.push("missing-paint");
  if (missingAnchors.length) problems.push("missing-anchor");
  if (wrong.length) problems.push("row-text");
  if (flat(text) !== flat(spec.lines.map((r) => r[4]).join("")))
    problems.push("content");
  if (
    bands.some(
      ([a, t, b, u]) =>
        !spec.lines.some(
          ([left, y, right, h, , x = left, r = right]) =>
            Math.abs(((t + u) / 2) * spec.height - y + h * 0.34) < h * 0.66 &&
            b * spec.width >= x - h &&
            a * spec.width <= r + h,
        ),
    )
  )
    problems.push("outside");
  if (
    spec.kind === "reported" &&
    (!/for [𝜂η]-threshold decomposition, co-designed with GPU architecture/u.test(
      text,
    ) ||
      !text.endsWith("large-scale networks."))
  )
    problems.push("spacing");
  return {
    text,
    bands,
    problems,
    missing,
    missingAnchors,
    wrong,
    anchors: anchors.length,
  };
}
async function pinch(host, getLayer, original, record) {
  const page = getLayer().closest(".page");
  const bounds = host.getBoundingClientRect();
  const x = Math.round((bounds.left + bounds.right) / 2);
  const y = Math.round((bounds.top + bounds.bottom) / 2);
  const box = page.getBoundingClientRect();
  const fraction = (y - box.top) / box.height;
  if (fraction <= 0 || fraction >= 1) throw Error("pinch origin off page");
  // Drive the reader through a full pinch and back at the same screen point.
  // Wait at the peak so a stale 100% layer cannot pass the return check.
  let previous = 100;
  record.pinchDrift = [];
  // Capture this isolated test viewer without adding a debug API to Folio.
  const { PDFViewer } = await import("pdfjs-dist/web/pdf_viewer.mjs");
  const scale = PDFViewer.prototype.updateScale;
  let refresh;
  PDFViewer.prototype.updateScale = function (...args) {
    PDFViewer.prototype.updateScale = scale;
    refresh = () => this.refresh();
    return scale.apply(this, args);
  };
  const check = (stage) => {
    const text = copy(host);
    const bands = page.querySelectorAll(".selection-bands rect").length;
    const collapsed = window.getSelection().isCollapsed;
    if (
      text !== original.text ||
      bands !== original.bands.length ||
      collapsed
    ) {
      record.lost = {
        stage,
        zoom: previous,
        characters: text.length,
        bands,
        collapsed,
      };
      throw Error("pinch lost selection");
    }
  };
  for (const direction of [1, -1]) {
    for (let i = 0; i < 16; i++) {
      const next = previous + 2 * direction;
      host.dispatchEvent(
        new WheelEvent("wheel", {
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          deltaY: 100 * Math.log(previous / next),
        }),
      );
      previous = next;
      await new Promise(requestAnimationFrame);
    }
    await wait(
      () => Number(getLayer()?.dataset.zoom) === previous,
      host.parentElement,
    );
    const after = page.getBoundingClientRect();
    record.pinchDrift.push(after.top + fraction * after.height - y);
    check("zoom");
  }
  // A deferred canvas refresh can arrive after the new layer is usable.
  // Force that exact order even on runners where painting is very fast.
  const repaint = async () => {
    const before = getLayer();
    refresh();
    await wait(() => getLayer() && getLayer() !== before, host.parentElement);
  };
  await repaint();
  check("late repaint");
  window.getSelection().removeAllRanges();
  await repaint();
  if (copy(host) || page.querySelector(".selection-bands rect"))
    throw Error("repaint revived a cleared selection");
  record.repeatedRefresh = true;
}
async function stress(host, getLayer, nav, spec, original, record) {
  record.transitions = [];
  for (const gesture of ["flick", "interrupted", "zero-mask"]) {
    const result = drag(host, getLayer(), spec, false, gesture);
    if (result.problems.length || result.text !== original.text)
      throw Error(gesture);
    record.transitions.push(gesture);
  }
  const picked = host.picked;
  for (const percent of [115, 85, 130, 70, 100]) {
    const before =
      params.has("deferFit") && percent === 130
        ? deferPrecedingPages(getLayer().closest(".page"))
        : undefined;
    nav.current.zoom(percent / 100);
    await wait(
      () => Number(getLayer()?.dataset.zoom) === percent,
      host.parentElement,
    );
    const layer = getLayer();
    if (before !== undefined)
      record.zoomShift = layer.closest(".page").offsetTop - before;
    if (picked !== host.picked) throw Error("zoom triggered another selection");
    if (copy(host) !== original.text || window.getSelection().isCollapsed)
      throw Error("zoom lost text at " + percent);
    const rects = layer.parentElement.querySelectorAll(".selection-bands rect");
    if (rects.length !== original.bands.length)
      throw Error("zoom lost paint at " + percent);
    for (const [i, el] of Array.from(rects).entries()) {
      const view = el.ownerSVGElement.viewBox.baseVal;
      const [l, t, w, h] = ["x", "y", "width", "height"].map(
        (key, i) =>
          Number(el.getAttribute(key)) / (i % 2 ? view.height : view.width),
      );
      if (
        [l, t, l + w, t + h].some(
          (n, k) => Math.abs(n - original.bands[i][k]) > 0.0005,
        )
      )
        throw Error("zoom shifted paint at " + percent);
    }
    record.transitions.push(percent);
  }
  if (params.has("deferFit")) await pinch(host, getLayer, original, record);
}
async function run(queue) {
  const slot = document.createElement("section");
  slot.className = "native";
  document.querySelector("#root").append(slot);
  const root = createRoot(slot);
  while (queue.length) {
    const spec = queue.shift();
    const { id, page, kind } = spec;
    const record = { id, page, kind, lines: spec.lines.length, problems: [] };
    const nav = { current: null };
    const pdfUrl = id.startsWith("xlj-")
      ? "/local-library/papers/" + id.slice(4) + ".pdf"
      : "/api/library/papers/" + id + "/file";
    let doc,
      stage = "fetch";
    try {
      const response = await fetch(pdfUrl);
      if (!response.ok) throw Error("missing file");
      const file = await response.blob();
      if (spec.sha256) {
        stage = "digest";
        const digest = await crypto.subtle.digest(
          "SHA-256",
          await file.arrayBuffer(),
        );
        const actual = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        if (actual !== spec.sha256) throw Error("PDF changed since discovery");
      }
      stage = "parse";
      doc = await parsePdf(file);
      stage = "render";
      flushSync(() =>
        root.render(
          createElement(PdfPage, {
            pid: id,
            pdfUrl,
            doc,
            navigation: nav,
            start: page,
            pan: false,
            smart: true,
            onSelection: (e) => (slot.querySelector(".continuous").picked = e),
            onPage: params.has("deferFit")
              ? deferPageFit(slot, spec, record)
              : () => {},
            onZoom: () => {},
            onLayout: () => {},
          }),
        ),
      );
      const host = slot.querySelector(".continuous");
      const getLayer = () =>
        host.querySelector(
          '.page[data-page-number="' +
            page +
            '"] .paper-selection[data-smart="true"]',
        );
      stage = "text layer";
      await wait(getLayer, slot);
      const layer = getLayer();
      if (params.has("deferFit")) {
        const target = layer.closest(".page");
        record.fitShift = target.offsetTop - record.unfittedTop;
        record.openOffset =
          target.getBoundingClientRect().top - host.getBoundingClientRect().top;
      }
      stage = "forward";
      const forward = drag(host, layer, spec, false);
      stage = "reverse";
      const backward = drag(host, layer, spec, true);
      const problems = new Set([...forward.problems, ...backward.problems]);
      const differences = [];
      if (forward.text !== backward.text) differences.push("text");
      if (forward.anchors !== backward.anchors) differences.push("anchors");
      const a = forward.bands,
        b = backward.bands;
      if (a.length !== b.length) differences.push("count");
      else {
        for (let i = 0; i < a.length; i++) {
          for (let j = 0; j < 4; j++) {
            const delta = Math.abs(a[i][j] - b[i][j]);
            if (!(delta <= 0.0001)) differences.push([i, j, a[i][j], b[i][j]]);
          }
        }
      }
      if (differences.length) {
        problems.add("direction");
        record.differences = differences;
      }
      Object.assign(record, {
        problems: [...problems],
        wrong: forward.wrong,
        missing: forward.missing,
        missingAnchors: forward.missingAnchors,
        bands: forward.bands.length,
        anchors: forward.anchors,
        characters: forward.text.length,
      });
      if (problems.size)
        debug[id] = {
          text: forward.text,
          reverse: forward.text === backward.text ? undefined : backward.text,
          ...(problems.has("direction") && {
            anchorCounts: [forward.anchors, backward.anchors],
            forwardBands: forward.bands,
            backwardBands: backward.bands,
            reverseIssues: backward.problems,
          }),
        };
      stage = "stress";
      if (!problems.size && params.has("stress"))
        await stress(host, getLayer, nav, spec, forward, record);
      if (spec.wordProbe) {
        stage = "word";
        record.wordIssues = checkWord(host, getLayer(), spec);
        if (record.wordIssues.length) record.problems.push("word");
      }
      if (params.has("hold")) {
        stage = "native";
        // Zoom replaces the original layer and may scroll an endpoint away.
        // Restore the full drag before native input and pixel measurements.
        if (spec.wordProbe || params.has("stress"))
          drag(host, getLayer(), spec, true);
        window.probe = {
          spec,
          host,
          get layer() {
            return getLayer();
          },
          nav,
          drag,
          replayGesture: (turn) =>
            replayGesture(host, getLayer(), spec, forward, turn),
          endpoints,
          forward,
          backward,
        };
        await new Promise((resolve) => (window.advance = resolve));
      }
    } catch (e) {
      record.problems.push(e.message);
      const at = slot.querySelector('.page[data-page-number="' + page + '"]');
      const layer = at?.querySelector(".paper-selection");
      // Keep failure evidence even if the test failed before its first
      // native snapshot. Never store PDF content or copied text here.
      record.failure = {
        stage,
        hit: e.hit,
        viewport: [innerWidth, innerHeight, devicePixelRatio],
        visible: document.visibilityState,
        pageTop: at?.getBoundingClientRect().top,
        canvas: !!at?.querySelector("canvas"),
        zoom: layer?.dataset.zoom,
        smart: layer?.dataset.smart,
      };
    } finally {
      window.getSelection()?.removeAllRanges();
      flushSync(() => root.render(null));
      await doc?.destroy().catch(() => {});
      all.reports.push(record);
      if (record.problems.length) all.failures++;
      update();
    }
  }
  root.unmount();
}
update();
const lanes = params.has("stress")
  ? 1
  : Math.max(1, Math.min(3, Number(params.get("lanes")) || 1));
await Promise.all(Array.from({ length: lanes }, () => run(cases)));
all.done = true;
update();
