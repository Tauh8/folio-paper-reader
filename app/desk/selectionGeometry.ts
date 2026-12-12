import type { Placed } from "./readingOrder";
export type Rect = [number, number, number, number];

// A 1×1 SVG loses visible rows during partial WebKit repaints. Keep document
// coordinates normalized, but give even a narrow glyph several SVG units.
const highlightUnits = 10_000;
export const highlightViewBox = `0 0 ${highlightUnits} ${highlightUnits}`;
export function highlightBox([l, t, r, b]: Rect) {
  return {
    x: l * highlightUnits,
    y: t * highlightUnits,
    width: (r - l) * highlightUnits,
    height: (b - t) * highlightUnits,
  };
}

// Each mounted span shares its page's immutable caret table across zooms.
export const spanCarets = new WeakMap<HTMLElement, Float32Array>();

const clamp = (n: number) => Math.max(0, Math.min(1, n));
export const lineKey = (a: Placed) => a.col + "-" + a.line;
type Line = { top: number; bottom: number; right: number; edge: number };

// One vertical band per printed line, including superscripts and inline citations.
export function printedLines(order: Placed[], width: number, height: number) {
  const lines = new Map<string, Line>();
  const columns = new Map<number, Line[]>();
  for (const a of order) {
    const id = lineKey(a);
    let line = lines.get(id);
    if (!line) {
      line = { top: 1, bottom: 0, right: 0, edge: 0 };
      lines.set(id, line);
      if (!columns.has(a.col)) columns.set(a.col, []);
      columns.get(a.col)!.push(line);
    }
    line.top = Math.min(line.top, clamp((a.y - a.h * 0.83) / height));
    line.bottom = Math.max(line.bottom, clamp((a.y + a.h * 0.19) / height));
    line.edge = line.right = Math.max(line.right, clamp((a.x + a.w) / width));
  }
  for (const column of columns.values()) {
    column.sort((a, b) => a.top - b.top);
    for (let i = 1; i < column.length; i++) {
      const prev = column[i - 1],
        next = column[i];
      if (
        prev.bottom <= next.top ||
        next.bottom <= prev.bottom ||
        prev.top === next.top
      )
        continue;
      const middle = (prev.bottom + next.top) / 2;
      prev.bottom = middle;
      next.top = middle;
    }
    // Justified prose often varies by a fraction of a glyph at the outer edge.
    // Snap near-equal ends only; short lines keep their own measured width.
    column.sort((a, b) => b.right - a.right);
    let edge = -1;
    for (const line of column) {
      if (edge < 0 || edge - line.right > 0.003) edge = line.right;
      line.edge = edge;
    }
  }
  return lines;
}

type Piece = { el: HTMLElement; from: number; to: number };

// All hit boxes use the same page coordinates as the ink, so scrolling,
// zoom and a late font load cannot change which printed line owns a point.
// Each text layer is immutable once mounted and owns its own index.
type HitBox<T> = {
  element: T;
  column?: number;
  rect: Rect;
  baseline: number;
  height: number;
};
type PageIndex = { boxes: HitBox<HTMLElement>[]; top: number; bottom: number };
const hitBoxes = new WeakMap<HTMLElement, PageIndex>();
// Dragging can start in an indent or in the whitespace after a short line.
// Keep explicit pixel limits for precise actions such as double-clicking.
export type SnapLimit = number | "drag";
const rowAllowance = 2.5;
export function nearestSpan<T>(
  boxes: HitBox<T>[],
  width: number,
  height: number,
  x: number,
  y: number,
  limit?: SnapLimit,
  split = 0.5,
) {
  let best: T | undefined;
  const column = x < width * split ? 1 : 2;
  let bestDist = Infinity,
    bestArea = Infinity;
  for (const box of boxes) {
    const [l, t, r, b] = box.rect;
    const h = (b - t) * height;
    if (h <= 0 || r <= l) continue;
    const dx = Math.max(l * width - x, x - r * width, 0);
    const dy = Math.max(t * height - y, y - b * height, 0);
    if (limit !== undefined) {
      // At higher zoom the same PDF offset can exceed the pixel floor.
      // Cap the allowance by the font size for tall rotated bounding boxes.
      const radius =
        limit === "drag"
          ? Math.max(44, rowAllowance * Math.min(h, box.height * height))
          : limit;
      const vertical =
        limit === "drag" ? Math.max(h * 1.35, 14) : Math.max(2, limit);
      if (dx > radius || dy > vertical) continue;
    }
    // A short paragraph end or first-line indent leaves whitespace on
    // the correct row. Within a couple of em, vertical alignment dominates.
    // A direct hit on another column still wins over this allowance.
    const outside = Math.max(0, dx - h * rowAllowance);
    const glyphDy = Math.max(
      (box.baseline - box.height * 0.83) * height - y,
      y - (box.baseline + box.height * 0.19) * height,
      0,
    );
    // The median gutter may cut through a hanging indent by a few points.
    const across =
      dx > h * 0.45 && box.column && box.column !== column
        ? Math.min(dx, h)
        : 0;
    const d =
      outside * outside +
      across * across +
      6 * dy * dy +
      0.02 * (dx * dx + glyphDy * glyphDy);
    const area = (r - l) * box.height;
    if (d < bestDist || (d === bestDist && area < bestArea)) {
      best = box.element;
      bestDist = d;
      bestArea = area;
    }
  }
  return best;
}

function boxesFor(layer: HTMLElement, bounds: DOMRect) {
  let index = hitBoxes.get(layer);
  if (!index) {
    const boxes: HitBox<HTMLElement>[] = [];
    let top = 1,
      bottom = 0;
    for (const el of layer.querySelectorAll<HTMLElement>(
      ":scope > [data-line]",
    )) {
      if (el.firstChild?.nodeType !== Node.TEXT_NODE) continue;
      const d = el.dataset;
      let rect: Rect = [
        Number(d.pdfLeft),
        Number(d.lineTop),
        Number(d.pdfRight),
        Number(d.lineBottom),
      ];
      if (d.rotated) {
        const r = el.getBoundingClientRect();
        rect = [
          (r.left - bounds.left) / bounds.width,
          (r.top - bounds.top) / bounds.height,
          (r.right - bounds.left) / bounds.width,
          (r.bottom - bounds.top) / bounds.height,
        ];
      }
      const height = Number(d.fontHeight);
      // Allow a near miss above/below the outermost row. Farther into
      // the paper margin the horizontal position has no reading meaning.
      top = Math.min(top, rect[1] - height * 0.5);
      bottom = Math.max(bottom, rect[3] + height * 0.5);
      boxes.push({
        element: el,
        column: Number(d.col),
        rect,
        baseline: Number(d.baseline),
        height,
      });
    }
    index = { boxes, top: clamp(top), bottom: clamp(bottom) };
    hitBoxes.set(layer, index);
  }
  return index;
}

export function spanAtPoint(
  layer: HTMLElement,
  x: number,
  y: number,
  limit?: SnapLimit,
) {
  const bounds = layer.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const { boxes, top, bottom } = boxesFor(layer, bounds);
  if (
    limit === undefined &&
    boxes.length &&
    layer.classList.contains("paper-selection")
  ) {
    // During a drag, both sides of the seam denote the same insertion
    // point. Use reading order rather than whichever column is nearest.
    const row = (y - bounds.top) / bounds.height;
    if (row <= top) return { span: boxes[0].element, offset: 0 };
    if (row >= bottom) {
      const span = boxes[boxes.length - 1].element;
      return { span, offset: span.firstChild!.textContent!.length };
    }
  }
  const detail =
    limit === undefined
      ? null
      : layer.parentElement?.querySelector<HTMLElement>(".paper-detail");
  const span = nearestSpan(
    detail ? boxes.concat(boxesFor(detail, bounds).boxes) : boxes,
    bounds.width,
    bounds.height,
    x - bounds.left,
    y - bounds.top,
    limit,
    Number(layer.dataset.gutter) || 0.5,
  );
  if (span) return { span, offset: undefined };
}

export function selectedLayers(host: HTMLElement, range: Range) {
  const detail =
    range.startContainer.parentElement?.closest<HTMLElement>(".paper-detail");
  if (detail) return detail.contains(range.endContainer) ? [detail] : [];
  return host.querySelectorAll<HTMLElement>(".paper-selection");
}

export function selectedPieces(layer: HTMLElement, range: Range) {
  const pieces: Piece[] = [];
  // Every child between the two endpoints is selected. In particular, never
  // ask the browser to rediscover the membership of each intermediate line
  // while its native selection and the SVG are both being updated.
  const spans = layer.children;
  function boundary(node: Node, offset: number, end: boolean) {
    if (node === layer) return offset;
    const child = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (child?.parentElement === layer)
      return Array.prototype.indexOf.call(spans, child) + Number(end);
    return end ? spans.length : 0;
  }
  const start = boundary(range.startContainer, range.startOffset, false);
  const end = boundary(range.endContainer, range.endOffset, true);
  for (let i = start; i < end; i++) {
    const el = spans[i] as HTMLElement;
    const node = el.firstChild;
    if (!node || el.dataset.line === undefined) continue;
    const len = node.textContent?.length ?? 0;
    const from =
      range.startContainer === node
        ? range.startOffset
        : range.startContainer === el
          ? range.startOffset > 0
            ? len
            : 0
          : 0;
    const to =
      range.endContainer === node
        ? range.endOffset
        : range.endContainer === el
          ? range.endOffset > 0
            ? len
            : 0
          : len;
    if (from < to) pieces.push({ el, from, to });
  }
  return pieces;
}

export function printedRect(
  el: HTMLElement,
  from: number,
  to: number,
  box: DOMRect,
  clip: Range,
): Rect {
  const d = el.dataset,
    node = el.firstChild!;
  let left = Number(d.pdfLeft),
    right = Number(d.pdfRight);
  const len = node.textContent!.length;
  const carets = spanCarets.get(el);
  if (carets && (from > 0 || to < len)) {
    const width = right - left;
    right = left + width * carets[to];
    left += width * carets[from];
  } else if (d.rotated || from > 0 || to < len) {
    clip.setStart(node, from);
    clip.setEnd(node, to);
    const b = clip.getBoundingClientRect();
    if (d.rotated)
      return [
        clamp((b.left - box.left) / box.width),
        clamp((b.top - box.top) / box.height),
        clamp((b.right - box.left) / box.width),
        clamp((b.bottom - box.top) / box.height),
      ];
    const whole = el.getBoundingClientRect(),
      width = right - left;
    if (whole.width) {
      right = left + width * clamp((b.right - whole.left) / whole.width);
      left += width * clamp((b.left - whole.left) / whole.width);
    }
  }
  if (Math.abs(right - Number(d.lineRight)) < 0.00001)
    right = Number(d.lineEdge);
  return [clamp(left), Number(d.lineTop), clamp(right), Number(d.lineBottom)];
}

// Keep the native range for handles, accessibility, keyboard selection and copy.
// Only its paint is replaced. Each page owns a non-interactive, normalized SVG.
export function paintSelection(host: HTMLElement) {
  const ns = "http://www.w3.org/2000/svg";
  const sel = window.getSelection();
  const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
  const active = new Set<SVGSVGElement>();
  if (
    range &&
    host.contains(range.startContainer) &&
    host.contains(range.endContainer)
  ) {
    const clip = document.createRange();
    for (const layer of selectedLayers(host, range)) {
      if (!range.intersectsNode(layer)) continue;
      const box = layer.getBoundingClientRect();
      const rects: Rect[] = [];
      let line: string | undefined;
      for (const { el, from, to } of selectedPieces(layer, range)) {
        const r = printedRect(el, from, to, box, clip),
          last = rects.at(-1);
        if (r[2] <= r[0] || r[3] <= r[1]) continue;
        const id = el.dataset.line;
        if (
          !el.dataset.rotated &&
          last &&
          line === id &&
          r[0] <= last[2] + 0.02 &&
          r[2] >= last[0] - 0.02
        ) {
          last[0] = Math.min(last[0], r[0]);
          last[2] = Math.max(last[2], r[2]);
        } else rects.push(r);
        line = el.dataset.rotated ? undefined : id;
      }
      if (!rects.length) continue;
      let svg = layer.parentElement!.querySelector<SVGSVGElement>(
        ":scope > .selection-bands",
      );
      if (!svg) {
        svg = document.createElementNS(ns, "svg");
        svg.classList.add("selection-bands");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("viewBox", highlightViewBox);
        svg.setAttribute("preserveAspectRatio", "none");
        layer.parentElement!.insertBefore(svg, layer);
      }
      active.add(svg);
      // A drag typically changes only the trailing edge. Leave the other
      // painted lines mounted instead of invalidating the entire surface.
      for (const [i, bounds] of rects.entries()) {
        const rect = svg.children[i] ?? document.createElementNS(ns, "rect");
        for (const [attr, value] of Object.entries(highlightBox(bounds)))
          if (rect.getAttribute(attr) !== String(value))
            rect.setAttribute(attr, String(value));
        if (!rect.parentNode) svg.appendChild(rect);
      }
      while (svg.children.length > rects.length) svg.lastElementChild!.remove();
    }
  }
  for (const svg of host.querySelectorAll<SVGSVGElement>(".selection-bands"))
    if (!active.has(svg)) svg.remove();
}
