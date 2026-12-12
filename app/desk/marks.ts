import type { Anchor, Rect } from "./selection";
export type Point = [number, number];
export type Segment = { page: number; rects: Rect[]; points?: Point[] };
export type Mark = {
  id: string;
  kind: "highlight" | "label" | "ink";
  text: string;
  quote: string;
  color: string;
  segments: Segment[];
  revision: number;
  margin?: { page: number; rect: Rect; lines: string[]; font: number } | null;
};
export type LibraryInfo = {
  marks: Mark[];
  desktop: string | null;
  source: boolean;
};

// An appended excerpt can revisit a page or skip pages. Only collapse runs
// that are actually contiguous in the saved selection.
export function pageLabel(
  parts: readonly Pick<Segment, "page">[],
  fallback?: number,
) {
  const pages = [...new Set(parts.map((part) => part.page))].sort(
    (a, b) => a - b,
  );
  if (!pages.length && fallback) pages.push(fallback);
  if (!pages.length) return "";
  const ranges: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const start = pages[i];
    while (pages[i + 1] === pages[i] + 1) i++;
    ranges.push(start === pages[i] ? String(start) : start + "–" + pages[i]);
  }
  return "第 " + ranges.join("、") + " 页";
}

export function segments(anchors: Anchor[]): Segment[] {
  const byPage = new Map<number, Segment>();
  let last: Anchor | undefined;
  for (const a of anchors) {
    let seg = byPage.get(a.page);
    if (!seg) {
      seg = { page: a.page, rects: [] };
      byPage.set(a.page, seg);
    }
    const r = seg.rects.at(-1);
    if (
      r &&
      a.page === last?.page &&
      a.line === last.line &&
      a.rect[0] >= r[0] &&
      a.rect[0] - r[2] < 0.02
    ) {
      r[1] = Math.min(r[1], a.rect[1]);
      r[2] = Math.max(r[2], a.rect[2]);
      r[3] = Math.max(r[3], a.rect[3]);
    } else seg.rects.push([...a.rect]);
    last = a;
  }
  return Array.from(byPage.values());
}
const flat = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_{}^‐‑–\u00ad-]/gu, "");
export function matches(anchors: Anchor[], quote: string) {
  const target = flat(quote),
    whole = anchors.map((a) => flat(a.text)).join("");
  if (!target) return [];
  const found: { quote: string; segments: Segment[] }[] = [];
  for (
    let pos = whole.indexOf(target);
    pos >= 0 && found.length < 12;
    pos = whole.indexOf(target, pos + 1)
  ) {
    let start = 0;
    const selected: Anchor[] = [];
    for (const a of anchors) {
      const length = flat(a.text).length,
        end = start + length;
      if (end > pos && start < pos + target.length && length) {
        const r: Rect = [...a.rect];
        const width = r[2] - r[0];
        r[0] += (width * Math.max(0, pos - start)) / length;
        r[2] -= (width * Math.max(0, end - pos - target.length)) / length;
        selected.push({ ...a, rect: r });
      }
      start = end;
    }
    if (selected.length) found.push({ quote, segments: segments(selected) });
  }
  return found;
}
