import type {
  PDFOperatorList,
  TextItem,
} from "pdfjs-dist/types/src/display/api";
import type { Placed } from "./readingOrder.ts";

type Library = Pick<typeof import("pdfjs-dist"), "OPS" | "Util">;
type Glyph = { unicode: string; width: number; isSpace?: boolean };
type Run = { item: TextItem; text: string; starts: number[]; ends: number[] };
const originTolerance = 0.08; // PDF points, including Float32 matrix rounding

// A justified PDF line may have a single invisible fallback-font span, yet
// contain several independently positioned drawing commands. Only accept
// measurements matching the source text, font, baseline, origin and width.
function finish(run: Run) {
  const { item, starts, ends } = run;
  const { str, width, transform } = item;
  const origin = transform[4];
  if (Math.abs(ends[ends.length - 1] - origin - width) > transform[0] * 0.03)
    return;
  const result = new Float32Array(str.length + 1);
  let previous = 0;
  for (let i = 0, j = 0; i < str.length; i++) {
    if (/\s/.test(str[i])) continue;
    if (i) {
      const gap = starts[j] - ends[j - 1];
      // A space inserted by the text extractor owns the actual printed gap.
      // Between touching letters split the kerning adjustment at the middle.
      for (let k = previous + 1; k <= i; k++) {
        const part =
          i === previous + 1 ? 0.5 : (k - previous - 1) / (i - previous - 1);
        const position = (ends[j - 1] + gap * part - origin) / width;
        if (!(position > result[k - 1] && position < 1)) return;
        result[k] = position;
      }
    }
    previous = i;
    j++;
  }
  result[str.length] = 1;
  return result;
}

export function glyphPositions(
  items: Placed[],
  ops: PDFOperatorList,
  { OPS, Util }: Library,
) {
  const offsets = new Map<TextItem, Float32Array>();
  const origins = new Map<string, TextItem[]>();
  function key(font: string, x: number, y: number) {
    return font + "|" + Math.round(x) + "|" + Math.round(y);
  }
  for (const { item, rotated } of items) {
    const { str, transform } = item;
    if (
      rotated ||
      item.dir !== "ltr" ||
      str.length < 2 ||
      str.trim() !== str ||
      !(item.width > 0 && transform[0] > 0) ||
      Math.abs(transform[1]) > 0.001
    )
      continue;
    const [, , , , x, y] = transform;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    // The two representations may round to opposite sides of a cell.
    const cells = new Set<string>();
    for (const dx of [-originTolerance, originTolerance])
      for (const dy of [-originTolerance, originTolerance])
        cells.add(key(item.fontName, x + dx, y + dy));
    for (const id of cells) {
      const matches = origins.get(id) ?? [];
      matches.push(item);
      origins.set(id, matches);
    }
  }
  if (!origins.size) return offsets;
  let run: Run | undefined;
  function letter(font: string, x: number, y: number, end: number, s: string) {
    if (!s || !(end > x)) return;
    if (
      !run ||
      run.item.fontName !== font ||
      Math.abs(run.item.transform[5] - y) > originTolerance ||
      !run.text.startsWith(s, run.starts.length)
    ) {
      run = undefined;
      const matches = origins.get(key(font, x, y));
      if (!matches) return;
      const item = matches.find(
        (a) =>
          Math.abs(a.transform[4] - x) < originTolerance &&
          Math.abs(a.transform[5] - y) < originTolerance &&
          a.str.startsWith(s),
      );
      if (!item) return;
      run = { item, text: item.str.replace(/\s/g, ""), starts: [], ends: [] };
    }
    for (let k = 0; k < s.length; k++) {
      run.starts.push(x + ((end - x) * k) / s.length);
      run.ends.push(x + ((end - x) * (k + 1)) / s.length);
    }
    if (run.starts.length === run.text.length) {
      const table = finish(run);
      if (table) offsets.set(run.item, table);
      run = undefined;
    }
  }
  const identity = [1, 0, 0, 1, 0, 0];
  let state = {
    ctm: identity,
    tm: identity,
    font: "",
    size: 0,
    scale: 1,
    rise: 0,
    spacing: 0,
    word: 0,
    leading: 0,
    lineX: 0,
    x: 0,
    y: 0,
  };
  const stack: (typeof state)[] = [];
  function move(x: number, y: number) {
    state.lineX += x;
    state.x = state.lineX;
    state.y += y;
  }
  for (let i = 0; i < ops.fnArray.length; i++) {
    const args = ops.argsArray[i];
    switch (ops.fnArray[i]) {
      case OPS.save:
        stack.push({ ...state });
        break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...state });
        if (args[0]) state.ctm = Util.transform(state.ctm, args[0]);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        state = stack.pop() ?? state;
        break;
      case OPS.transform:
        state.ctm = Util.transform(state.ctm, args);
        break;
      case OPS.beginText:
        state.tm = identity;
        state.x = state.lineX = state.y = 0;
        break;
      case OPS.setTextMatrix:
        state.tm = args.length === 6 ? args : args[0];
        state.x = state.lineX = state.y = 0;
        break;
      case OPS.setFont:
        [state.font, state.size] = args;
        break;
      case OPS.setCharSpacing:
        state.spacing = args[0];
        break;
      case OPS.setWordSpacing:
        state.word = args[0];
        break;
      case OPS.setHScale:
        state.scale = args[0] / 100;
        break;
      case OPS.setTextRise:
        state.rise = args[0];
        break;
      case OPS.setLeading:
        state.leading = -args[0];
        break;
      case OPS.nextLine:
        move(0, state.leading);
        break;
      case OPS.setLeadingMoveText:
        state.leading = args[1];
        move(args[0], args[1]);
        break;
      case OPS.moveText:
        move(args[0], args[1]);
        break;
      case OPS.showText:
      case OPS.showSpacedText: {
        const [a, b, c, d, e, f] = Util.transform(state.ctm, state.tm);
        const x0 = e + c * (state.y + state.rise),
          y = f + d * (state.y + state.rise);
        for (const glyph of args[0] as (number | Glyph)[]) {
          if (typeof glyph === "number") {
            state.x -= (glyph * state.size * state.scale) / 1000;
            continue;
          }
          const x = x0 + a * state.x;
          state.x +=
            ((glyph.width * state.size) / 1000 +
              state.spacing +
              (glyph.isSpace ? state.word : 0)) *
            state.scale;
          if (Math.abs(b) > 0.0001 || !glyph.unicode) continue;
          const text = glyph.unicode.normalize("NFKC").replace(/\s/g, "");
          letter(state.font, x, y, x0 + a * state.x, text);
        }
        break;
      }
    }
  }
  return offsets;
}
