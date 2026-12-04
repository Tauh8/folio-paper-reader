import type { Placed } from "./data";
import type { Rect } from "./selection";

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const key = (a: Placed) => a.col + "-" + a.line;
type Line = { top: number; bottom: number; right: number; edge: number };

// One vertical band per printed line, including superscripts and inline citations.
export function printedLines(order: Placed[], width: number, height: number) {
  const lines = new Map<string, Line>();
  const columns = new Map<number, Line[]>();
  for (const a of order) {
    const id = key(a);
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

export function selectedPieces(layer: HTMLElement, range: Range) {
  const pieces: Piece[] = [];
  for (const el of layer.querySelectorAll<HTMLElement>(
    ":scope > [data-line]",
  )) {
    const node = el.firstChild;
    if (!node || !range.intersectsNode(node)) continue;
    const from = range.startContainer === node ? range.startOffset : 0;
    const to =
      range.endContainer === node
        ? range.endOffset
        : (node.textContent?.length ?? 0);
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
  if (d.rotated || from > 0 || to < len) {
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
    for (const layer of host.querySelectorAll<HTMLElement>(
      ".paper-selection",
    )) {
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
          r[0] >= last[0] &&
          r[0] - last[2] < 0.02
        ) {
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
        svg.setAttribute("viewBox", "0 0 1 1");
        svg.setAttribute("preserveAspectRatio", "none");
        layer.parentElement!.insertBefore(svg, layer);
      }
      active.add(svg);
      const frag = document.createDocumentFragment();
      for (const [l, t, r, b] of rects) {
        const rect = document.createElementNS(ns, "rect");
        for (const [attr, value] of Object.entries({
          x: l,
          y: t,
          width: r - l,
          height: b - t,
        }))
          rect.setAttribute(attr, String(value));
        frag.append(rect);
      }
      svg.replaceChildren(frag);
    }
  }
  for (const svg of host.querySelectorAll<SVGSVGElement>(".selection-bands"))
    if (!active.has(svg)) svg.remove();
}
