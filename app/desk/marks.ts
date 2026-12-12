import type { Anchor, Rect } from "./selection";
export type Point = [number, number];
export type Segment = { page: number; rects: Rect[]; points?: Point[] };
export type TextStyle = "highlight" | "underline" | "strike";
export type Mark = {
  id: string;
  kind: TextStyle | "label" | "ink";
  width?: number;
  placement?: "margin" | "pin" | null;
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

export const markNames = {
  highlight: "高亮",
  underline: "下划线",
  strike: "删除线",
  ink: "手写",
  label: "标签",
};
export function isTextMark(mark: Mark) {
  return mark.kind !== "label" && mark.kind !== "ink";
}

// Earlier Harness notes had a UUID v5 derived from the request and
// position. Manual notes have random IDs, even when the color matches.
export function wantsMargin(m: Mark) {
  return (
    !!m.text.trim() &&
    isTextMark(m) &&
    (m.placement
      ? m.placement === "margin"
      : !!m.margin ||
        (m.id[14] === "5" && m.kind === "highlight" && m.color === "#a4d7c5"))
  );
}

export function firstPosition(m: Mark) {
  const s = m.segments[0];
  return s.rects[0]?.[1] ?? s.points?.[0]?.[1] ?? 0;
}

export type Edit = { before?: Mark; after?: Mark };
export type Gesture = Edit[];

export function replaceMarks(old: Mark[], edits: Gesture) {
  const updated = new Map(
    edits.map(({ before, after }) => [(before || after)!.id, after]),
  );
  const marks: Mark[] = [];
  for (const m of old) {
    if (!updated.has(m.id)) marks.push(m);
    else {
      const next = updated.get(m.id);
      if (next) marks.push(next);
      updated.delete(m.id);
    }
  }
  for (const m of updated.values()) if (m) marks.push(m);
  return marks;
}

// History stores immutable values, never the revision to PUT on replay.
// A deletion followed by an undo re-creates the mark at revision 1.
export function replay(
  marks: Mark[],
  gesture: Gesture,
  redo: boolean,
): Gesture {
  const index = new Map(marks.map((m) => [m.id, m]));
  return gesture.map(({ before, after }) => {
    const target = redo ? after : before;
    const current = index.get((before || after)!.id);
    return {
      before: current,
      after: target
        ? { ...target, revision: current?.revision ?? 0 }
        : undefined,
    };
  });
}

// Keep the outside rail in reading order even if the right column
// begins above the left one. A full-width heading separates sections.
export function orderNotes(rows: Mark[]) {
  const ordered: Mark[] = [];
  let page = 0;
  const right: Mark[] = [];
  for (const m of rows) {
    const seg = m.segments[0];
    const [l, , r] = seg.rects[0];
    if (page !== seg.page || (l < 0.47 && r > 0.54))
      ordered.push(...right.splice(0));
    page = seg.page;
    if (l > 0.5) right.push(m);
    else ordered.push(m);
  }
  return ordered.concat(right);
}
export function arrangeNotes(
  desired: number[],
  heights: number[],
  height: number,
  gap = 14,
) {
  const tops: number[] = [];
  let end = gap;
  for (let i = 0; i < desired.length; i++) {
    tops.push(Math.max(end, desired[i]));
    end = tops[i] + heights[i] + gap;
  }
  if (end <= height) return tops;
  // A packed page gets a scrollable margin. Do not waste the first
  // screen of that margin on empty space above the first anchor.
  const minimum = heights.reduce((sum, h) => sum + h + gap, gap);
  if (minimum > height) {
    let y = gap;
    return heights.map((h) => {
      const top = y;
      y += h + gap;
      return top;
    });
  }
  end = height - gap;
  for (let i = tops.length - 1; i >= 0; i--) {
    tops[i] = Math.min(tops[i], end - heights[i]);
    end = tops[i] - gap;
  }
  return tops;
}
