import type { PDFOperatorList } from "pdfjs-dist/types/src/display/api";
import type { Placed } from "./readingOrder.ts";

// TextContent includes strings outside the crop of an embedded figure.
// Only pay for a second pass on pages with genuinely overlapping text.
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
) {
  const bounds = new Map<string, Set<number[]> | null>();
  const stack: State[] = [];
  let state: State = { matrix: viewport };
  const { fnArray, argsArray } = ops;
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.beginAnnotation:
      case OPS.beginGroup:
        // Separate coordinate spaces. Absence of proof must retain text.
        return items;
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
        if (args[1]) {
          const box = [Infinity, Infinity, -Infinity, -Infinity];
          Util.axialAlignedBoundingBox(args[1], state.matrix, box);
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
  return items.filter((a) => {
    const boxes = bounds.get(a.item.fontName);
    if (!boxes || a.rotated) return true;
    for (const [l, t, r, b] of boxes)
      if (
        a.x + a.w + a.h >= l &&
        a.x - a.h <= r &&
        a.y + a.h >= t &&
        a.y - 1.5 * a.h <= b
      )
        return true;
    return false;
  });
}
