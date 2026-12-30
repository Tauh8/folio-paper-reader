import {
  paintSelection,
  printedRect,
  selectedLayers,
  selectedPieces,
  spanAtPoint,
  spanCarets,
  type Rect,
  type SnapLimit,
} from "./selectionGeometry";
import { cleanText, wrapJoin } from "./pdfText";

export type ExcerptRun = {
  text: string;
  font: string;
  scale: number;
  script?: string;
  image?: { src: string; widthEm: number; width: number; height: number };
};
export type { Rect } from "./selectionGeometry";
export type Anchor = { page: number; line: string; text: string; rect: Rect };
export type Excerpt = {
  anchors: Anchor[];
  text: string;
  page: number;
  runs: ExcerptRun[];
};
type Fragment = { el: HTMLElement; text: string; whole: boolean };

// Fraction bars, roots and stacked limits require the original two-dimensional
// layout. Only a fully selected, compact equation gets a single image.
function equationImage(
  parts: Fragment[],
  canvas: HTMLCanvasElement,
  bodyEm: number,
) {
  if (!parts.every((p) => p.whole)) return;
  if (
    (parts
      .map((p) => p.text)
      .join(" ")
      .match(/[A-Za-z]{3,}/g)?.length ?? 0) > 6
  )
    return;
  let left = 1,
    right = 0,
    top = 1,
    bottom = 0;
  for (const { el } of parts) {
    const d = el.dataset;
    left = Math.min(left, Number(d.pdfLeft));
    right = Math.max(right, Number(d.pdfRight));
    const baseline = Number(d.baseline),
      h = Number(d.fontHeight);
    top = Math.min(top, baseline - h);
    bottom = Math.max(bottom, baseline + h * 0.32);
  }
  const x = Math.max(0, Math.floor(left * canvas.width) - 2),
    y = Math.max(0, Math.floor(top * canvas.height) - 2);
  const width = Math.min(canvas.width, Math.ceil(right * canvas.width) + 2) - x;
  const height =
    Math.min(canvas.height, Math.ceil(bottom * canvas.height) + 2) - y;
  if (
    !(width > 0 && height > 0 && bodyEm > 0) ||
    height > bodyEm * 10 ||
    width * height > 4e6
  )
    return;
  const snap = document.createElement("canvas");
  snap.width = width;
  snap.height = height;
  const ctx = snap.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(canvas, x, y, width, height, 0, 0, width, height);
  return { src: snap.toDataURL(), widthEm: width / bodyEm, width, height };
}

function selectedEquations(
  parts: Fragment[],
  layer: HTMLElement,
  canvas: HTMLCanvasElement | null,
  bodyEm: number,
) {
  const equations = new Map<
    string,
    {
      first: Fragment;
      last: Fragment;
      image: NonNullable<ExcerptRun["image"]>;
      text: string;
    }
  >();
  if (!canvas) return equations;
  const groups = new Map<string, Fragment[]>();
  // A layout box can also enclose fragments on either side of prose.
  // Only replace an uninterrupted sequence, or the excerpt reorders words.
  for (const p of parts) {
    const id = p.el.dataset.equation;
    if (id === undefined) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(p);
  }
  for (const [id, group] of groups) {
    if (
      parts.indexOf(group[group.length - 1]) - parts.indexOf(group[0]) + 1 !==
        group.length ||
      group.length !==
        layer.querySelectorAll('[data-equation="' + id + '"]').length
    )
      continue;
    const image = equationImage(group, canvas, bodyEm);
    if (image)
      equations.set(id, {
        first: group[0],
        last: group[group.length - 1],
        image,
        text: cleanText(
          group.map((p) => (p.el.dataset.prefix || "") + p.text).join(""),
        ),
      });
  }
  return equations;
}

function addPageRuns(
  runs: ExcerptRun[],
  parts: Fragment[],
  layer: HTMLElement,
) {
  const paper = layer.closest(".page")!;
  const canvas = paper.querySelector<HTMLCanvasElement>(
    ".canvasWrapper canvas",
  );
  const bodySize = Number(layer.dataset.bodySize);
  const context = parts
    .map((p) => (p.el.dataset.prefix || "") + p.text)
    .join("");
  const equations = selectedEquations(
    parts,
    layer,
    canvas,
    (bodySize * (canvas?.width ?? 0)) / Number(layer.dataset.pdfWidth),
  );
  let previous: HTMLElement | undefined;
  for (const part of parts) {
    const d = part.el.dataset;
    const equation =
      d.equation === undefined ? undefined : equations.get(d.equation);
    if (equation && part !== equation.first) continue;
    const value = equation?.text ?? part.text.replace(/\u00ad/g, "");
    if (!value) continue;
    const image = equation?.image;
    const lastEl = equation?.last.el ?? part.el;
    const last = runs.at(-1);
    const newLine = !previous || d.line !== previous.dataset.line;
    const paragraph =
      previous &&
      newLine &&
      d.col === previous.dataset.col &&
      (Number(d.baseline) - Number(previous.dataset.baseline) >
        1.65 *
          Math.max(Number(d.fontHeight), Number(previous.dataset.fontHeight)) ||
        (Number(previous.dataset.excerptScale) > 1.1 &&
          Number(d.excerptScale) <= 1.05 &&
          !previous.dataset.script));
    let space = last
      ? paragraph
        ? "\n\n"
        : newLine || d.prefix
          ? " "
          : ""
      : "";
    if (
      last &&
      newLine &&
      !paragraph &&
      !last.image &&
      /[A-Za-z]-$/.test(last.text) &&
      /^[a-z]/.test(value)
    ) {
      last.text =
        last.text.slice(0, -1) + (wrapJoin(last.text, value, context) ?? "-");
      space = "";
    }
    const font = d.excerptFont || "serif",
      scale = Number(d.excerptScale) || 1,
      script = d.script;
    if (
      last &&
      !image &&
      !last.image &&
      last.font === font &&
      last.scale === scale &&
      last.script === script
    ) {
      last.text += space + value;
    } else {
      if (space && last) {
        // Separators belong to the text flow, including between two equations.
        if (last.image) runs.push({ text: space, font: "serif", scale: 1 });
        else last.text += space;
      }
      runs.push({
        text: value,
        font,
        scale,
        script,
        image,
      });
    }
    previous = lastEl;
  }
}

export function readExcerpt(
  host: HTMLElement,
  formatted = true,
): Excerpt | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (
    !host.contains(range.startContainer) ||
    !host.contains(range.endContainer)
  )
    return null;
  let text = "",
    page = 0;
  const runs: ExcerptRun[] = [];
  const anchors: Anchor[] = [];
  for (const layer of selectedLayers(host, range)) {
    if (!range.intersectsNode(layer)) continue;
    const parts: Fragment[] = [];
    const layerBox = layer.getBoundingClientRect();
    const pageNum = Number(
      layer.closest<HTMLElement>(".page")!.dataset.pageNumber,
    );
    const clip = document.createRange();
    for (const { el, from, to } of selectedPieces(layer, range)) {
      const val = el.firstChild!.textContent!;
      if (!page) page = pageNum;
      const chunk = val.slice(from, to),
        script = el.dataset.script;
      text +=
        (text ? el.dataset.prefix || "" : "") +
        (script && from === 0 ? script + "{" + chunk + "}" : chunk);
      if (formatted && text.length <= 16000) {
        const word = /\S+/gu;
        for (const m of chunk.matchAll(word)) {
          const rect = printedRect(
            el,
            from + m.index!,
            from + m.index! + m[0].length,
            layerBox,
            clip,
          );
          if (rect[2] > rect[0] && rect[3] > rect[1])
            anchors.push({
              page: pageNum,
              line: el.dataset.col + "." + el.dataset.line,
              text: m[0],
              rect,
            });
        }
        parts.push({ el, text: chunk, whole: from === 0 && to === val.length });
      }
    }
    if (formatted && text.length <= 16000) addPageRuns(runs, parts, layer);
    if (parts.length || (!formatted && text)) text += "\n";
  }
  const value = cleanText(text);
  return value ? { text: value, page, runs, anchors } : null;
}

type Point = { node: Node; offset: number };

const probeRange =
  typeof document !== "undefined" ? document.createRange() : null;

function findLayerAtPoint(
  x: number,
  y: number,
  host: HTMLElement,
  allowNearest: boolean,
): HTMLElement | null {
  const target = document.elementFromPoint(x, y);
  const direct = target
    ?.closest<HTMLElement>(".page")
    ?.querySelector<HTMLElement>(".paper-selection");
  if (direct && host.contains(direct)) return direct;
  if (!allowNearest) return null;

  let best: HTMLElement | null = null,
    bestDist = Infinity;
  for (const layer of host.querySelectorAll<HTMLElement>(
    ".page > .paper-selection",
  )) {
    const b = layer.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) continue;
    const dy = Math.max(b.top - y, y - b.bottom, 0);
    // Pages can have different widths. In a vertical viewer moving
    // sideways across the gutter must not switch the target page.
    if (dy < bestDist) {
      bestDist = dy;
      best = layer;
    }
  }
  return best;
}

function caretOffsetInSpan(span: HTMLElement, x: number, y: number): number {
  const node = span.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return 0;
  const text = node.textContent || "";
  const len = text.length;
  if (!len) return 0;

  const box = span.getBoundingClientRect();
  if (span.dataset.rotated) {
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
    };
    const pos = doc.caretPositionFromPoint?.(x, y);
    if (pos?.offsetNode === node) return Math.max(0, Math.min(len, pos.offset));
    const r = doc.caretRangeFromPoint?.(x, y);
    if (r?.startContainer === node)
      return Math.max(0, Math.min(len, r.startOffset));
    return y < (box.top + box.bottom) / 2 ? 0 : len;
  }

  // One midpoint rule for measured PDF glyphs and fallback browser ranges.
  const rtl = span.dir === "rtl";
  const carets = spanCarets.get(span);
  const bounds = carets && span.parentElement?.getBoundingClientRect();
  const start = Number(span.dataset.pdfLeft),
    width = Number(span.dataset.pdfRight) - start;
  if (!bounds) {
    if (x <= box.left + 1) return rtl ? len : 0;
    if (x >= box.right - 1) return rtl ? 0 : len;
  }
  const range = probeRange ?? document.createRange();
  // A mathematical letter may be two UTF-16 code units, and an accent
  // can share its base's ink. Never put the caret inside either glyph.
  const boundaries = graphemes(node, text);
  let lo = 0,
    hi = boundaries ? boundaries.length - 1 : len;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const from = boundaries?.[mid] ?? mid;
    const to = boundaries?.[mid + 1] ?? mid + 1;
    let cx: number;
    if (carets && bounds) {
      cx =
        bounds.left +
        (start + (width * (carets[from] + carets[to])) / 2) * bounds.width;
    } else {
      range.setStart(node, from);
      range.setEnd(node, to);
      const cr = range.getBoundingClientRect();
      if (cr.width <= 0 && cr.height <= 0) {
        lo = mid + 1;
        continue;
      }
      cx = (cr.left + cr.right) / 2;
    }
    if (rtl ? x < cx : x > cx) lo = mid + 1;
    else hi = mid;
  }
  return boundaries?.[lo] ?? lo;
}

const clusters = new WeakMap<Node, number[]>();
let segmenter: Intl.Segmenter | undefined;
function graphemes(node: Node, text: string) {
  if (
    !/[\uD800-\uDFFF\u200D\p{M}]/u.test(text) &&
    !/[\u{10000}-\u{10FFFF}]/u.test(text)
  )
    return;
  let offsets = clusters.get(node);
  if (!offsets) {
    segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    offsets = Array.from(segmenter.segment(text), (part) => part.index);
    offsets.push(text.length);
    clusters.set(node, offsets);
  }
  return offsets;
}

function hit(
  x: number,
  y: number,
  host: HTMLElement,
  anchor?: Point,
  limit: SnapLimit = 0,
): Point | null {
  const layer =
    anchor?.node.parentElement?.closest<HTMLElement>(".paper-detail") ??
    findLayerAtPoint(x, y, host, !!anchor);
  if (!layer) return null;

  const point = pointInLayer(layer, x, y, anchor ? undefined : limit);
  if (!anchor) {
    host.querySelector(".paper-detail.active")?.classList.remove("active");
    point?.node.parentElement
      ?.closest(".paper-detail")
      ?.classList.add("active");
  }
  return point;
}

function pointInLayer(
  layer: HTMLElement,
  x: number,
  y: number,
  limit?: SnapLimit,
): Point | null {
  const target = spanAtPoint(layer, x, y, limit);
  const best = target?.span;
  if (!best?.firstChild) return null;
  const offset = target?.offset ?? caretOffsetInSpan(best, x, y);
  return { node: best.firstChild, offset };
}

function comparePoints(a: Point, b: Point): number {
  if (a.node === b.node) return a.offset - b.offset;
  const rel = a.node.compareDocumentPosition(b.node);
  if (rel & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (rel & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}

function applySelectionRange(anchor: Point, point: Point) {
  const sel = window.getSelection();
  if (!sel) return;
  const cmp = comparePoints(anchor, point);
  if (cmp === 0) {
    sel.collapse(anchor.node, anchor.offset);
    return;
  }
  const [start, end] = cmp < 0 ? [anchor, point] : [point, anchor];
  try {
    sel.setBaseAndExtent(anchor.node, anchor.offset, point.node, point.offset);
  } catch {}
  // WebKit can collapse or truncate setBaseAndExtent across user-select:none
  // siblings (.paper-marks) or across page boundaries. Enforce canonical Range.
  const current = sel.rangeCount ? sel.getRangeAt(0) : null;
  if (
    !current ||
    sel.isCollapsed ||
    current.startContainer !== start.node ||
    current.endContainer !== end.node ||
    current.startOffset !== start.offset ||
    current.endOffset !== end.offset
  ) {
    const r = document.createRange();
    r.setStart(start.node, start.offset);
    r.setEnd(end.node, end.offset);
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

// PDF.js discards and rebuilds page nodes on resize. Save PDF item indices,
// not screen coordinates or a live Range which collapses on removal.
function bookmark(node: Node | null, offset: number, host: HTMLElement) {
  const span = node?.parentElement;
  const layer = span?.parentElement;
  const page = layer?.closest<HTMLElement>(".page");
  const index = span?.dataset.sourceIndex;
  if (!page || !layer || index === undefined || !host.contains(page)) return;
  const text = node?.textContent;
  const smart = layer.dataset.smart;
  const kind = layer.classList.contains("paper-detail")
    ? ".paper-detail"
    : ".paper-selection";
  return (ready: PageReady): Point | null => {
    if (!ready(page)) return null;
    const target = page.querySelector<HTMLElement>(
      kind + '[data-smart="' + smart + '"]',
    );
    const replacement = target?.querySelector(
      '[data-source-index="' + index + '"]',
    )?.firstChild;
    if (!replacement || replacement.textContent !== text) return null;
    if (kind === ".paper-detail") target?.classList.add("active");
    return { node: replacement, offset };
  };
}

type PageReady = (page: HTMLElement) => boolean;

// PDF.js may not render an offscreen page again until the reader scrolls
// back to it. Preserve normalized ink and plain text across that interval.
function snapshotSelection(host: HTMLElement) {
  const text = readExcerpt(host, false)?.text;
  if (!text) return;
  paintSelection(host);
  const ink = Array.from(
    host.querySelectorAll<SVGSVGElement>(".selection-bands"),
    (svg) => ({
      page: svg.parentElement!,
      svg,
    }),
  );
  return {
    text,
    ready: (check: PageReady) => ink.every(({ page }) => check(page)),
    paint() {
      for (const { page, svg } of ink) {
        if (
          !svg.isConnected &&
          host.contains(page) &&
          !page.querySelector(".selection-bands")
        )
          page.insertBefore(svg, page.firstChild);
      }
    },
  };
}

export function enableSelection(
  host: HTMLElement,
  deliver: (e: Excerpt) => void,
  requestPage: (page: number) => void,
) {
  const listeners = new AbortController();
  const opts = { signal: listeners.signal };
  let restore: ((ready: PageReady) => boolean) | undefined;
  let snapshot: ReturnType<typeof snapshotSelection>;
  let pendingPage = 0;
  function waitFor(page?: HTMLElement) {
    const next = Number(page?.dataset.pageNumber ?? 0);
    if (next === pendingPage) return;
    pendingPage = next;
    requestPage(next);
  }
  function remember() {
    // An overlapping resize can leave the DOM range on just one page.
    // Preserve the complete pair until a user gesture supersedes it.
    if (restore) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const from = bookmark(sel.anchorNode, sel.anchorOffset, host);
    const to = bookmark(sel.focusNode, sel.focusOffset, host);
    if (!from || !to) return;
    snapshot = snapshotSelection(host);
    restore = (ready) => {
      const a = from(ready),
        b = to(ready);
      if (!a || !b || (snapshot && !snapshot.ready(ready))) return false;
      const current = window.getSelection();
      if (current && !current.isCollapsed && !host.contains(current.anchorNode))
        return true;
      applySelectionRange(a, b);
      if (anchor) anchor = a;
      paintSelection(host);
      return true;
    };
  }
  const reset = () => {
    restore = undefined;
    snapshot = undefined;
    waitFor();
  };
  function forget() {
    if (!restore) return;
    reset();
    const sel = window.getSelection();
    if (sel && host.contains(sel.anchorNode)) sel.removeAllRanges();
    paintSelection(host);
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !(e.target as Element).closest(
          ".zoom-controls, .panel-grip, .selection-toolbar",
        )
      )
        forget();
    },
    { ...opts, capture: true },
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.metaKey || e.ctrlKey || e.key === "Meta" || e.key === "Control")
        return;
      if (e.key === "Escape" || e.shiftKey) forget();
    },
    opts,
  );
  let anchor: Point | null = null,
    pointerId: number | undefined,
    primarySeen = false,
    moving = false,
    x0 = 0,
    y0 = 0,
    x = 0,
    y = 0,
    frame = 0;
  let paintFrame = 0,
    finishFrame = 0;
  const schedulePaint = () => {
    if (!paintFrame)
      paintFrame = requestAnimationFrame(() => {
        paintFrame = 0;
        if (snapshot) snapshot.paint();
        else paintSelection(host);
      });
  };
  document.addEventListener("selectionchange", schedulePaint, opts);
  const finish = () => {
    cancelAnimationFrame(finishFrame);
    finishFrame = 0;
    const result = readExcerpt(host);
    if (result) deliver(result);
  };
  function pointer() {
    const b = host.getBoundingClientRect();
    return {
      cx: Math.min(b.right - 2, Math.max(b.left + 2, x)),
      cy: Math.min(b.bottom - 2, Math.max(b.top + 2, y)),
    };
  }
  function extend() {
    if (!anchor || !moving || !anchor.node.isConnected) return;
    const { cx, cy } = pointer();
    const point = hit(cx, cy, host, anchor);
    if (point) {
      applySelectionRange(anchor, point);
      schedulePaint();
    }
  }
  // A fast release may land on a visible canvas before OCR or the text
  // layer finishes. Resolve the original PDF point, never an adjacent page
  // or the screen position after a subsequent scroll.
  function deferRelease(start: Point) {
    if (start.node.parentElement?.closest(".paper-detail")) return false;
    const { cx, cy } = pointer();
    const page = document
      .elementFromPoint(cx, cy)
      ?.closest<HTMLElement>(".page");
    const origin = start.node.parentElement?.closest<HTMLElement>(".page");
    if (!page || !origin || !host.contains(page)) return false;
    // Scrolling can outrun text analysis even when both endpoints have
    // loaded. A DOM range would silently join two non-adjacent pages.
    const first = Number(origin.dataset.pageNumber);
    const last = Number(page.dataset.pageNumber);
    const pages = [page];
    if (Math.abs(first - last) > 1) {
      const low = Math.min(first, last),
        high = Math.max(first, last);
      for (const el of host.querySelectorAll<HTMLElement>(
        ".page[data-page-number]",
      )) {
        const n = Number(el.dataset.pageNumber);
        if (n > low && n < high) pages.push(el);
      }
    }
    const missing = pages.find((p) => !p.querySelector(".paper-selection"));
    if (!missing) return false;
    const from = bookmark(start.node, start.offset, host);
    const box = page.getBoundingClientRect();
    if (!from || !box.width || !box.height) return false;
    const u = (cx - box.left) / box.width,
      v = (cy - box.top) / box.height;
    window.getSelection()?.removeAllRanges();
    snapshot = undefined;
    restore = (ready) => {
      const waiting = pages.find((p) => !ready(p));
      if (waiting) {
        waitFor(waiting);
        return false;
      }
      const a = from(ready),
        layer = page.querySelector<HTMLElement>(".paper-selection");
      if (!a || !layer) return false;
      const current = page.getBoundingClientRect();
      const b = pointInLayer(
        layer,
        current.left + u * current.width,
        current.top + v * current.height,
      );
      if (b) {
        applySelectionRange(a, b);
        paintSelection(host);
        finish();
      }
      return true;
    };
    waitFor(missing);
    return true;
  }
  let lastScrollFrame = 0,
    edgeSince = 0,
    direction = 0;
  function endGesture() {
    pointerId = undefined;
    anchor = null;
    moving = false;
    host.classList.remove("selecting-text");
    cancelAnimationFrame(frame);
    cancelAnimationFrame(finishFrame);
    frame = finishFrame = 0;
  }
  window.addEventListener("blur", endGesture, opts);
  function autoScroll(now: number) {
    frame = 0;
    if (!moving) return;
    const r = host.getBoundingClientRect();
    const edge = 44;
    const delta =
      y < r.top + edge
        ? Math.max(-34, (y - r.top - edge) * 0.85)
        : y > r.bottom - edge
          ? Math.min(34, (y - r.bottom + edge) * 0.85)
          : 0;
    if (delta) {
      // Give a drag ending on the first or last visible line time to finish
      // before scrolling moves that line out from under the pointer.
      if (Math.sign(delta) !== direction) {
        direction = Math.sign(delta);
        edgeSince = now;
        lastScrollFrame = 0;
      }
      if (y >= r.top && y <= r.bottom && now - edgeSince < 140) {
        frame = requestAnimationFrame(autoScroll);
        return;
      }
      const elapsed = lastScrollFrame
        ? Math.min(200, now - lastScrollFrame)
        : 16.7;
      lastScrollFrame = now;
      host.scrollTop += (delta * elapsed) / 16.7;
      extend();
      frame = requestAnimationFrame(autoScroll);
    } else direction = 0;
  }
  host.addEventListener(
    "pointerdown",
    (e) => {
      const el = e.target as Element | null;
      if (
        !el ||
        el.closest(".paper-marks") ||
        el.closest("button, input, textarea, select, a:not(.pdf-link-hit)") ||
        e.button ||
        e.pointerType !== "mouse" ||
        e.detail > 1 ||
        host.classList.contains("pan")
      )
        return;
      endGesture();
      // Do not intercept native scrollbar drags on host.
      const hr = host.getBoundingClientRect();
      if (
        e.clientX >= hr.left + host.clientWidth ||
        e.clientY >= hr.top + host.clientHeight
      )
        return;
      anchor = hit(e.clientX, e.clientY, host, undefined, "drag");
      if (!anchor) {
        if (el.closest(".pdfViewer")) {
          window.getSelection()?.removeAllRanges();
          paintSelection(host);
          e.preventDefault();
        }
        return;
      }
      direction = 0;
      pointerId = e.pointerId;
      primarySeen = Boolean(e.buttons & 1);
      x = e.clientX;
      y = e.clientY;
      x0 = x + host.scrollLeft;
      y0 = y + host.scrollTop;
      window.getSelection()?.collapse(anchor.node, anchor.offset);
      paintSelection(host);
      e.preventDefault();
    },
    opts,
  );
  // Track displacement in the document. When the reader scrolls with a
  // trackpad while holding the button, the cursor can stay exactly still.
  const moved = () =>
    moving ||
    Math.hypot(x + host.scrollLeft - x0, y + host.scrollTop - y0) >= 3;
  function dragToPointer() {
    if (!anchor || !moved()) return;
    if (!moving) host.classList.add("selecting-text");
    moving = true;
    extend();
    if (!frame) frame = requestAnimationFrame(autoScroll);
  }
  host.addEventListener("scroll", dragToPointer, { ...opts, passive: true });
  document.addEventListener(
    "pointermove",
    (e) => {
      if (!anchor || e.pointerId !== pointerId) return;
      // WKWebView may deliver a primary down and its drag with a zero
      // button mask. Only infer a lost release after seeing the button.
      if (e.buttons & 1) primarySeen = true;
      else if (primarySeen || e.buttons) {
        endGesture();
        return;
      }
      x = e.clientX;
      y = e.clientY;
      dragToPointer();
    },
    opts,
  );
  document.addEventListener(
    "pointerup",
    (e) => {
      if (!anchor) {
        if (e.pointerType !== "mouse" && host.contains(e.target as Node))
          finishFrame = requestAnimationFrame(finish);
        return;
      }
      if (pointerId !== e.pointerId) return;
      x = e.clientX;
      y = e.clientY;
      // Short flicks can deliver the final pointerup before a pointermove.
      if (moved()) {
        moving = true;
        if (deferRelease(anchor)) {
          endGesture();
          return;
        }
        extend();
        paintSelection(host);
        endGesture();
        finish();
      } else endGesture();
    },
    opts,
  );
  document.addEventListener(
    "pointercancel",
    (e) => {
      if (e.pointerId === pointerId) endGesture();
    },
    opts,
  );
  host.addEventListener(
    "dblclick",
    (e) => {
      if (
        host.classList.contains("pan") ||
        (e.target as Element).closest(".paper-marks")
      )
        return;
      const point = hit(e.clientX, e.clientY, host, undefined, 6);
      if (!point) return;
      const value = point.node.textContent || "";
      const tokens = value.matchAll(
        /[\p{L}\p{M}\p{N}]+(?:[’'‐-][\p{L}\p{M}\p{N}]+)*|[^\s]/gu,
      );
      let offset = Math.min(point.offset, value.length - 1);
      if (offset > 0 && /\s/.test(value[offset])) offset--;
      for (const token of tokens) {
        if (offset < token.index! || offset >= token.index! + token[0].length)
          continue;
        applySelectionRange(
          { node: point.node, offset: token.index! },
          { node: point.node, offset: token.index! + token[0].length },
        );
        paintSelection(host);
        finish();
        break;
      }
    },
    opts,
  );
  host.addEventListener(
    "keyup",
    (e) => {
      if (e.shiftKey) finish();
    },
    opts,
  );
  document.addEventListener(
    "copy",
    (e) => {
      const target = e.target;
      if (
        target instanceof Element &&
        target.closest("input,textarea,[contenteditable=true]")
      )
        return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && !host.contains(sel.anchorNode)) return;
      const text = snapshot?.text ?? readExcerpt(host, false)?.text;
      if (text && e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData("text/plain", text);
      }
    },
    opts,
  );
  return {
    remember,
    forget,
    restore(ready: PageReady) {
      if (restore?.(ready)) reset();
      else snapshot?.paint();
    },
    dispose() {
      listeners.abort();
      endGesture();
      cancelAnimationFrame(paintFrame);
    },
  };
}
