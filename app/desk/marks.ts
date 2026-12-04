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
export const libraryUrl = (id: string) =>
  "/api/library/papers/" + encodeURIComponent(id);
export async function action<T>(
  id: string,
  path: string,
  method = "GET",
  payload?: unknown,
): Promise<T> {
  const response = await fetch(libraryUrl(id) + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Reader-Action": "1" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    cache: "no-store",
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw Error(data.error || "文献服务未能完成操作");
  return data;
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
