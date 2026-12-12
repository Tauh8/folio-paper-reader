import type { PDFOperatorList } from "pdfjs-dist/types/src/display/api";
import type { Placed } from "./readingOrder.ts";

// TextContent includes strings outside the crop of an embedded figure.
// Only crop extracted text when overlapping strings suggest invisible ink.
export function overlapsText(items: Placed[]) {
  const sorted = items
    .filter((a) => !a.rotated && a.w > a.h)
    .sort((a, b) => a.y - b.y);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.y - a.y > a.h * 0.68) break;
      if (
        a.item.fontName === b.item.fontName ||
        Math.abs(a.index - b.index) <= 2
      )
        continue;
      if (
        Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) >
        Math.min(a.w, b.w) * 0.75
      )
        return true;
    }
  }
  return false;
}

type State = { matrix: number[]; clip?: number[]; font?: string };
type Operators = Pick<typeof import("pdfjs-dist"), "OPS" | "Util">;

// Keep a conservative union of the places where each font can paint.
// If a font was used outside a cropped form, it may belong to body text.
// In that case no part of it is discarded. All boxes are in viewport units.
export function visibleFormText(
  items: Placed[],
  viewport: number[],
  ops: PDFOperatorList,
  { OPS, Util }: Operators,
  crop = true,
) {
  const bounds = new Map<string, Set<number[]> | null>();
  const stack: State[] = [];
  let state: State = { matrix: viewport };
  const { fnArray, argsArray } = ops;
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.beginAnnotation:
        // Keep the original raw text on pages with separate coordinate
        // spaces. We only use their form bounds as evidence in smart mode.
        crop = false;
        i = fnArray.indexOf(OPS.endAnnotation, i + 1);
        if (i < 0) return items;
        break;
      case OPS.beginGroup:
        crop = false;
        if (fnArray[i + 1] !== OPS.paintFormXObjectBegin) return items;
        break;
      case OPS.save:
        stack.push({ ...state });
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        if (!stack.length) return items;
        state = stack.pop()!;
        break;
      case OPS.transform:
        state.matrix = Util.transform(state.matrix, args);
        break;
      case OPS.paintFormXObjectBegin: {
        stack.push({ ...state });
        if (args[0]) state.matrix = Util.transform(state.matrix, args[0]);
        // For a transparency group PDF.js puts BBox on beginGroup and
        // keeps the transform on the following form. Apply it exactly once.
        const bbox =
          args[1] ??
          (fnArray[i - 1] === OPS.beginGroup && argsArray[i - 1][0]?.bbox);
        if (bbox) {
          const box = [Infinity, Infinity, -Infinity, -Infinity];
          Util.axialAlignedBoundingBox(bbox, state.matrix, box);
          if (box.length !== 4 || !box.every(Number.isFinite)) return items;
          state.clip = box;
        }
        break;
      }
      case OPS.setFont:
        state.font = args[0];
        break;
      case OPS.showSpacedText:
      case OPS.showText: {
        const { font, clip } = state;
        if (!font || bounds.get(font) === null) break;
        if (!clip) bounds.set(font, null);
        else {
          const boxes = bounds.get(font) ?? new Set<number[]>();
          boxes.add(clip);
          bounds.set(font, boxes);
        }
        break;
      }
    }
  }
  if (stack.length) return items;
  const visible: Placed[] = [];
  for (const a of items) {
    const boxes = bounds.get(a.item.fontName);
    if (!boxes || a.rotated) {
      visible.push(a);
      continue;
    }
    let intersects = false;
    let form: number[] | undefined;
    for (const box of boxes) {
      const [l, t, r, b] = box;
      if (
        a.x + a.w + a.h < l ||
        a.x - a.h > r ||
        a.y + a.h < t ||
        a.y - 1.5 * a.h > b
      )
        continue;
      intersects = true;
      if (a.x >= l - 1 && a.x + a.w <= r + 1 && a.y >= t && a.y <= b + 1) {
        if (form) {
          form = undefined; // several possible owners
          break;
        }
        form = box;
      }
    }
    if (!crop || intersects) visible.push(form ? { ...a, form } : a);
  }
  return visible;
}
