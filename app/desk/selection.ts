import {
  paintSelection,
  printedRect,
  selectedPieces,
} from "./selectionGeometry";
import { cleanText, wrapJoin } from "./pdfText";

export type ExcerptRun = {
  text: string;
  font: string;
  scale: number;
  script?: string;
  image?: { src: string; widthEm: number; width: number; height: number };
};
export type Rect = [number, number, number, number];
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
  // The equation number or a neighboring text column can interrupt the DOM
  // sequence between numerator and denominator. Group by the detected region.
  for (const p of parts) {
    const id = p.el.dataset.equation;
    if (id === undefined) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(p);
  }
  for (const [id, group] of groups) {
    if (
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
  for (const layer of host.querySelectorAll<HTMLElement>(".paper-selection")) {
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
    if (text) text += "\n";
  }
  const value = cleanText(text);
  return value ? { text: value, page, runs, anchors } : null;
}

type Point = { node: Node; offset: number };
function hit(
  x: number,
  y: number,
  host: HTMLElement,
  nearest = false,
): Point | null {
  const target = document.elementFromPoint(x, y);
  const layer = target
    ?.closest<HTMLElement>(".page")
    ?.querySelector<HTMLElement>(".paper-selection");
  if (!layer || !host.contains(layer)) return null;
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
  };
  const pos = doc.caretPositionFromPoint?.(x, y);
  const r = pos ? null : doc.caretRangeFromPoint?.(x, y);
  const node = pos?.offsetNode ?? r?.startContainer;
  if (node?.nodeType === Node.TEXT_NODE && layer.contains(node)) {
    // Chromium may return an interior caret for a click on the fractional
    // edge of a transformed PDF span. Use its painted edge in that case.
    const span = node.parentElement!;
    if (!span.dataset.rotated) {
      const box = span.getBoundingClientRect();
      const length = node.textContent!.length;
      const edge = Math.min(1.5, (box.width / Math.max(1, length)) * 0.4);
      if (y >= box.top - 1 && y <= box.bottom + 1) {
        const rtl = span.dir === "rtl";
        if (Math.abs(x - box.left) <= edge)
          return { node, offset: rtl ? length : 0 };
        if (Math.abs(x - box.right) <= edge)
          return { node, offset: rtl ? 0 : length };
      }
    }
    return { node, offset: pos?.offset ?? r!.startOffset };
  }
  if (!nearest) return null;
  let best: HTMLElement | undefined,
    distance = Infinity;
  for (const el of layer.querySelectorAll<HTMLElement>("[data-line]")) {
    const box = el.getBoundingClientRect();
    const dx = Math.max(box.left - x, x - box.right, 0);
    const dy = Math.max(box.top - y, y - box.bottom, 0);
    const d = dx * dx + 4 * dy * dy;
    if (d < distance) {
      distance = d;
      best = el;
    }
  }
  return best?.firstChild
    ? {
        node: best.firstChild,
        offset:
          x <
          (best.getBoundingClientRect().left +
            best.getBoundingClientRect().right) /
            2
            ? 0
            : best.textContent!.length,
      }
    : null;
}

export function enableSelection(
  host: HTMLElement,
  deliver: (e: Excerpt) => void,
) {
  const listeners = new AbortController();
  const opts = { signal: listeners.signal };
  let anchor: Point | null = null,
    moving = false,
    x0 = 0,
    y0 = 0,
    x = 0,
    y = 0,
    frame = 0;
  let paintFrame = 0;
  document.addEventListener(
    "selectionchange",
    () => {
      if (!paintFrame)
        paintFrame = requestAnimationFrame(() => {
          paintFrame = 0;
          paintSelection(host);
        });
    },
    opts,
  );
  const finish = () => {
    const result = readExcerpt(host);
    if (result) deliver(result);
  };
  function extend() {
    if (!anchor || !moving || !anchor.node.isConnected) return;
    const b = host.getBoundingClientRect();
    const point = hit(
      Math.min(b.right - 2, Math.max(b.left + 2, x)),
      Math.min(b.bottom - 2, Math.max(b.top + 2, y)),
      host,
      true,
    );
    if (point)
      window
        .getSelection()
        ?.setBaseAndExtent(
          anchor.node,
          anchor.offset,
          point.node,
          point.offset,
        );
  }
  let lastScrollFrame = 0;
  function autoScroll(now: number) {
    frame = 0;
    if (!moving) return;
    const r = host.getBoundingClientRect();
    const delta =
      y < r.top + 22
        ? Math.max(-24, y - r.top - 22)
        : y > r.bottom - 22
          ? Math.min(24, y - r.bottom + 22)
          : 0;
    if (delta) {
      const elapsed = lastScrollFrame
        ? Math.min(200, now - lastScrollFrame)
        : 16.7;
      lastScrollFrame = now;
      host.scrollTop += (delta * elapsed) / 16.7;
      extend();
      frame = requestAnimationFrame(autoScroll);
    } else lastScrollFrame = 0;
  }
  host.addEventListener(
    "pointerdown",
    (e) => {
      if (
        (e.target as Element).closest(".paper-marks") ||
        e.button ||
        e.pointerType !== "mouse" ||
        e.detail > 1 ||
        host.classList.contains("pan")
      )
        return;
      anchor = hit(e.clientX, e.clientY, host);
      if (!anchor) return;
      lastScrollFrame = 0;
      x0 = x = e.clientX;
      y0 = y = e.clientY;
      window.getSelection()?.collapse(anchor.node, anchor.offset);
      e.preventDefault();
    },
    opts,
  );
  document.addEventListener(
    "pointermove",
    (e) => {
      if (!anchor) return;
      x = e.clientX;
      y = e.clientY;
      if (!moving && Math.hypot(x - x0, y - y0) < 3) return;
      if (!moving) host.classList.add("selecting-text");
      moving = true;
      extend();
      if (!frame) frame = requestAnimationFrame(autoScroll);
    },
    opts,
  );
  document.addEventListener(
    "pointerup",
    (e) => {
      if (anchor && moving) {
        x = e.clientX;
        y = e.clientY;
        extend();
        finish();
      } else if (host.contains(e.target as Node)) requestAnimationFrame(finish);
      anchor = null;
      moving = false;
      host.classList.remove("selecting-text");
      cancelAnimationFrame(frame);
      frame = 0;
    },
    opts,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      anchor = null;
      moving = false;
      host.classList.remove("selecting-text");
    },
    opts,
  );
  host.addEventListener(
    "dblclick",
    (e) => {
      if (host.classList.contains("pan")) return;
      const point = hit(e.clientX, e.clientY, host);
      if (!point) return;
      const value = point.node.textContent || "";
      const tokens = value.matchAll(
        /[\p{L}\p{M}\p{N}]+(?:[’'‐-][\p{L}\p{M}\p{N}]+)*|[^\s]/gu,
      );
      const offset = Math.min(point.offset, value.length - 1);
      for (const token of tokens) {
        if (offset < token.index! || offset >= token.index! + token[0].length)
          continue;
        window
          .getSelection()
          ?.setBaseAndExtent(
            point.node,
            token.index!,
            point.node,
            token.index! + token[0].length,
          );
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
  host.addEventListener(
    "copy",
    (e) => {
      const result = readExcerpt(host, false);
      if (result && e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData("text/plain", result.text);
      }
    },
    opts,
  );
  return () => {
    listeners.abort();
    host.classList.remove("selecting-text");
    cancelAnimationFrame(paintFrame);
    cancelAnimationFrame(frame);
  };
}
