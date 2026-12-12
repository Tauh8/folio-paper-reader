import type {
  PDFDocumentProxy,
  PDFPageProxy,
  TextContent,
  TextItem,
} from "pdfjs-dist/types/src/display/api";

export type ViewportLike = {
  width: number;
  height: number;
  transform: number[];
};

export type RunningEdgeSignatures = {
  headers: Set<string>;
  footers: Set<string>;
};

export type Placed = {
  item: TextItem;
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  col: number;
  line: number;
  prefix: string;
  spaceAfter?: number;
  rotated?: boolean;
  rotatedMargin?: boolean;
  // Viewport bounds shared by text painted exclusively by an embedded form.
  form?: readonly number[];
};

type Segment = {
  h: number;
  x0: number;
  x1: number;
  items: Placed[];
};

export function normalizeEdgeSignature(text: string): string {
  return text
    .replace(/\d+/g, "#")
    .replace(/[\s\u00a0]+/g, " ")
    .trim()
    .toLowerCase();
}

function composeViewportMatrix(vt: number[], tm: number[]): number[] {
  const [va, vb, vc, vd, ve, vf] = vt;
  const [a, b, c, d, e, f] = tm;
  return [
    va * a + vc * b,
    vb * a + vd * b,
    va * c + vc * d,
    vb * c + vd * d,
    va * e + vc * f + ve,
    vb * e + vd * f + vf,
  ];
}

export function placeTextItems(
  items: TextContent["items"],
  v: ViewportLike,
  styles?: TextContent["styles"],
): Placed[] {
  const W = v.width,
    H = v.height;
  const placed: Placed[] = [];
  const byText = new Map<string, Placed[]>();

  let textIndex = 0;
  let afterSpace: number | undefined;
  for (const item of items) {
    if (!item || !("str" in item)) continue;
    const index = textIndex++;
    if (!item.str.trim()) {
      if (item.str && !item.hasEOL) afterSpace ??= index - 1;
      else afterSpace = undefined;
      continue;
    }
    const spaceAfter = afterSpace;
    afterSpace = undefined;
    // Ignore non-printable PDF control-character garbage (e.g. embedded figure streams).
    if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(item.str)) continue;
    const [m0, m1, m2, m3, vx, vy] = composeViewportMatrix(
      v.transform,
      item.transform,
    );
    const runScale = Math.hypot(m0, m1);
    const ascScale = Math.hypot(m2, m3);
    const h = ascScale || runScale || item.height || 10;
    const rotated = Math.abs(m1) > Math.abs(m0) * 0.25;

    let x: number, y: number, w: number;
    if (!rotated) {
      const adv = Math.max(0, item.width);
      x = m0 < 0 ? vx - adv : vx;
      y = vy;
      w = adv;
    } else {
      // For 90°/270° rotated text (e.g. vertical arXiv margin stamps), item.width
      // is the advance along the vertical axis, NOT the horizontal width.
      const adv = Math.max(0, item.width);
      const ux = runScale > 0 ? m0 / runScale : 0;
      const uy = runScale > 0 ? m1 / runScale : -1;
      const xs = [vx, vx + ux * adv, vx + m2, vx + ux * adv + m2];
      const ys = [vy, vy + uy * adv, vy + m3, vy + uy * adv + m3];
      const minX = Math.min(...xs),
        maxX = Math.max(...xs);
      const minY = Math.min(...ys),
        maxY = Math.max(...ys);
      x = minX;
      w = Math.max(1, maxX - minX);
      y = (minY + maxY) / 2;
    }

    // Drop completely off-page clipped artifacts.
    if (x + w <= -2 || x >= W + 2 || y + h * 0.5 <= -2 || y - h * 1.2 >= H + 2)
      continue;

    const rotatedMargin =
      rotated &&
      (x + w <= W * 0.1 || x >= W * 0.9 || /arXiv:\d{4}\.\d+/i.test(item.str));

    // Fake bold draws the same string twice with a tiny offset. Limit
    // comparisons to identical strings, especially on glyph-heavy pages.
    const matches = byText.get(item.str) ?? [];
    if (
      matches.some(
        (prev) =>
          Math.abs(prev.x - x) < 0.85 &&
          Math.abs(prev.y - y) < 0.85 &&
          Math.abs(prev.h - h) < 0.6,
      )
    )
      continue;
    const entry = {
      item,
      index,
      x,
      y,
      w,
      h,
      col: 0,
      line: 0,
      prefix: "",
      spaceAfter,
      rotated,
      rotatedMargin,
    };
    matches.push(entry);
    byText.set(item.str, matches);
    placed.push(entry);
  }
  // Some TeX extension fonts position large operators at their top.
  // Honor an explicit alignment with adjacent regular text first: an
  // inline symbol font can have the same unusual ascent and descent.
  if (styles) {
    for (const [i, a] of placed.entries()) {
      const face = styles[a.item.fontName];
      if (a.rotated || !face || !(face.ascent <= 0.12 && face.descent < -0.4))
        continue;
      const aligned = [placed[i - 1], placed[i + 1]].some(
        (b) =>
          b &&
          !b.rotated &&
          styles[b.item.fontName]?.ascent > 0.12 &&
          Math.abs(a.y - b.y) < a.h * 0.12 &&
          Math.max(a.x - b.x - b.w, b.x - a.x - a.w) < a.h,
      );
      if (!aligned) a.y += (0.83 - face.ascent) * a.h;
    }
  }
  return placed;
}

// Resolve raised / lowered symbols against a physically adjacent larger
// run. A nearer baseline across the gutter is unrelated to the equation.
// Keep original y values for paint and script formatting.
function inlineBaselines(sorted: Placed[]) {
  const anchors = new Map<Placed, Placed>();
  sorted.forEach((a, i) => {
    if (a.w > 6 * a.h || a.item.str.length > 14) return;
    let distance = Infinity;
    for (const direction of [-1, 1]) {
      for (let j = i + direction; j >= 0 && j < sorted.length; j += direction) {
        const b = sorted[j];
        const dy = Math.abs(a.y - b.y);
        if (dy > a.h * 1.2) break;
        if (a.h > b.h * 0.89 || a.h < b.h * 0.42 || dy > b.h * 0.59) continue;
        const dx = Math.max(a.x - b.x - b.w, b.x - a.x - a.w);
        if (dx < -0.24 * b.h || dx > 0.59 * b.h) continue;
        const d = Math.abs(dx) + dy;
        if (d < distance) {
          distance = d;
          anchors.set(a, b);
        }
      }
    }
  });
  // Each edge goes to a strictly taller glyph. A nested index can point
  // to a superscript, which in turn belongs to the main body baseline.
  const baselines = new Map<Placed, number>();
  for (const [item, parent] of anchors) {
    let base = parent;
    while (anchors.has(base)) base = anchors.get(base)!;
    baselines.set(item, base.y);
  }
  return baselines;
}

function clusterRows(items: Placed[]): Placed[][] {
  const rows: Placed[][] = [];
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const anchors = inlineBaselines(sorted);
  const y = (a: Placed) => anchors.get(a) ?? a.y;
  if (anchors.size) sorted.sort((a, b) => y(a) - y(b) || a.x - b.x);
  for (const a of sorted) {
    let row: Placed[] | undefined = rows[rows.length - 1];
    if (row) {
      // Prefer the longest run at body size over an isolated delimiter.
      const ref = row.reduce(
        (best, cur) =>
          cur.h > best.h || (cur.h === best.h && cur.w > best.w) ? cur : best,
        row[0],
      );
      const minH = Math.min(ref.h, a.h);
      const maxH = Math.max(ref.h, a.h);
      const tol = Math.max(2, minH * (minH < maxH * 0.88 ? 0.62 : 0.35));
      if (Math.abs(y(ref) - y(a)) > tol) row = undefined;
    }
    if (!row) {
      row = [];
      rows.push(row);
    }
    row.push(a);
  }
  rows.forEach((row) => row.sort((a, b) => a.x - b.x));
  return rows;
}

export type Gutter = {
  split: number;
  left: number;
  right: number;
};

export function findGutter(
  rows: Placed[][],
  width: number,
  height: number,
): Gutter | null {
  const lines = rows
    .filter((row) => {
      const y = row[0].y;
      return y >= height * 0.065 && y <= height * 0.935;
    })
    .map((row) => {
      const runs: { left: number; right: number }[] = [];
      for (const span of row) {
        if (span.rotated) continue;
        const last = runs[runs.length - 1];
        if (last && span.x - last.right < Math.max(3.5, span.h * 0.72)) {
          last.right = Math.max(last.right, span.x + span.w);
        } else {
          runs.push({ left: span.x, right: span.x + span.w });
        }
      }
      return { y: row[0].y, runs };
    })
    .filter((l) => l.runs.length > 0);

  let split = 0,
    best = 0;
  const margin = width * 0.007;
  for (let k = 38; k <= 62; k++) {
    const x = (width * k) / 100;
    const left: number[] = [],
      right: number[] = [];
    let crossing = 0;
    for (const line of lines) {
      if (line.runs.some((r) => r.left < x - margin && r.right > x + margin)) {
        crossing++;
        continue;
      }
      const substantial = line.runs.filter(
        (r) => r.right - r.left >= width * 0.16,
      );
      if (
        substantial.some(
          (r) => r.right <= x + margin && r.right >= x - width * 0.14,
        )
      )
        left.push(line.y);
      if (
        substantial.some(
          (r) => r.left >= x - margin && r.left <= x + width * 0.14,
        )
      )
        right.push(line.y);
    }
    if (left.length < 3 || right.length < 3) continue;
    const overlap =
      Math.min(left[left.length - 1], right[right.length - 1]) -
      Math.max(left[0], right[0]);
    if (overlap < width * 0.04) continue;
    const score =
      Math.min(left.length, right.length) -
      crossing * 0.85 -
      Math.abs(k - 50) * 0.12;
    if (score > best && score >= 2) {
      best = score;
      split = x;
    }
  }
  if (!split) return null;

  // Measure the true column edges around split so the corridor sits cleanly
  // in whitespace rather than clipping the leading edge of column 2.
  const leftEnds: number[] = [],
    rightStarts: number[] = [];
  for (const { runs } of lines) {
    for (const { left, right } of runs) {
      if (right - left < width * 0.16) continue;
      if (right <= split + width * 0.02 && right >= split - width * 0.13)
        leftEnds.push(right);
      if (left >= split - width * 0.02 && left <= split + width * 0.13)
        rightStarts.push(left);
    }
  }
  if (leftEnds.length < 3 || rightStarts.length < 3) {
    return { split, left: split - width * 0.008, right: split + width * 0.008 };
  }
  leftEnds.sort((a, b) => a - b);
  rightStarts.sort((a, b) => a - b);
  const gLeft = leftEnds[Math.floor((leftEnds.length - 1) * 0.8)];
  const gRight = rightStarts[Math.floor(rightStarts.length * 0.2)];
  if (gLeft < gRight) {
    return {
      split: (gLeft + gRight) / 2,
      left: gLeft,
      right: gRight,
    };
  }
  return { split, left: split - width * 0.008, right: split + width * 0.008 };
}

function buildRowSegments(row: Placed[], gutter: Gutter | null): Segment[] {
  const segs: Segment[] = [];
  const gutterWidth = gutter ? Math.max(6, gutter.right - gutter.left) : 0;

  for (const span of row) {
    const last = segs[segs.length - 1];
    if (last) {
      const gap = span.x - last.x1;
      // The abstract can be inset relative to the rest of the column. The
      // measured median corridor need not be completely empty on every row.
      const crossesGutter =
        gutter !== null &&
        last.x1 <= gutter.split + 3.5 &&
        span.x >= gutter.split - 3.5 &&
        gap >=
          Math.max(
            5.5,
            Math.min(gutterWidth * 0.5, Math.max(last.h, span.h) * 0.95),
          );
      // Merge horizontally contiguous text runs (including section numbers like "2  Related Work")
      // while NEVER merging across a detected column gutter.
      const maxIntraGap = Math.max(14, Math.max(last.h, span.h) * 1.9);
      if (!crossesGutter && gap <= maxIntraGap) {
        last.items.push(span);
        last.x1 = Math.max(last.x1, span.x + span.w);
        last.h = Math.max(last.h, span.h);
        continue;
      }
    }
    segs.push({
      h: span.h,
      x0: span.x,
      x1: span.x + span.w,
      items: [span],
    });
  }
  return segs;
}

export function orderNormalizedItems(
  entries: Placed[],
  width: number,
  height: number,
  pageNumber: number,
  fallbackGutter?: Gutter | null,
): { order: Placed[]; columns: boolean; gutter: Gutter | null } {
  // Keep rotated margin stamps (e.g. arXiv vertical banners) out of horizontal
  // row/gutter/wide calculations so they never shatter two-column reading order.
  const horizontal = entries.filter((a) => !a.rotated);
  const rotated = entries.filter((a) => a.rotated);

  const rows = clusterRows(horizontal);
  const gutter = findGutter(rows, width, height) ?? fallbackGutter ?? null;

  const abstractY =
    pageNumber === 1
      ? rows.find((row) =>
          row.some((a) => /^abstract[.:]?$/i.test(a.item.str.trim())),
        )?.[0].y
      : undefined;

  const order: Placed[] = [];
  let right: Placed[] = [];

  const crossTol = gutter
    ? Math.max(4, Math.min(width * 0.012, (gutter.right - gutter.left) * 0.35))
    : 0;

  rows.forEach((row, rowIndex) => {
    const segs = buildRowSegments(row, gutter);
    const aboveAbstract = abstractY !== undefined && row[0].y < abstractY - 2;

    // A row is wide if it sits in the page-1 title/author header above Abstract,
    // OR if an atomic horizontal segment genuinely spans across the column gutter.
    const spanningSeg =
      gutter !== null &&
      segs.some(
        (s) => s.x0 < gutter.left - crossTol && s.x1 > gutter.right + crossTol,
      );

    const wide = aboveAbstract || spanningSeg;
    if (wide && right.length) {
      order.push(...right);
      right = [];
    }

    for (const seg of segs) {
      let col = 0;
      if (gutter && !wide) {
        // Assign column atomically per whole segment (never slicing words or tiny spans!).
        const cx = (seg.x0 + seg.x1) / 2;
        col = cx < gutter.split ? 1 : 2;
      }
      for (const a of seg.items) {
        a.line = rowIndex;
        a.col = col;
        if (col === 2) right.push(a);
        else order.push(a);
      }
    }
  });
  order.push(...right);

  let extraLine = rows.length;
  // A tall heading in one column can be near two separate baselines in
  // the other. Once wide rows and column breaks are known, group each
  // column independently, without moving anything across a wide row.
  if (gutter) {
    for (let i = 0; i < order.length;) {
      const column = order[i].col;
      let end = i + 1;
      while (end < order.length && order[end].col === column) end++;
      if (column) {
        let at = i;
        for (const row of clusterRows(order.slice(i, end))) {
          for (const a of row) {
            a.line = extraLine;
            order[at++] = a;
          }
          extraLine++;
        }
      }
      i = end;
    }
  }

  // Append rotated items (e.g. chart axis labels) sorted by y after body flow
  // with unique line IDs so they never corrupt prose order or merge with body lines.
  for (const a of rotated.sort((a, b) => a.y - b.y || a.x - b.x)) {
    a.line = extraLine++;
    a.col = 0;
    order.push(a);
  }

  groupStackedScripts(order);
  assignPrefixes(order);
  return { order, columns: gutter !== null, gutter };
}

// For stacked scripts, x alone can weave the lower row into the middle
// of a word or fraction above it. Preserve contiguous same-level runs.
function groupStackedScripts(order: Placed[]) {
  for (let start = 0; start < order.length;) {
    let end = start + 1;
    let height = order[start].h;
    while (
      end < order.length &&
      order[end].line === order[start].line &&
      order[end].col === order[start].col
    ) {
      height = Math.max(height, order[end].h);
      end++;
    }
    for (let i = start; i < end;) {
      if (order[i].h >= height * 0.89) {
        i++;
        continue;
      }
      const first = i++;
      while (i < end && order[i].h < height * 0.89) i++;
      if (i - first < 3) continue;
      const runs: Placed[][] = [];
      for (const item of order
        .slice(first, i)
        .sort((a, b) => a.index - b.index)) {
        const last = runs.at(-1)?.at(-1);
        if (
          !last ||
          Math.abs(item.y - last.y) > 0.08 * height ||
          item.x < last.x ||
          item.x - last.x - last.w > height * 0.5
        )
          runs.push([]);
        runs.at(-1)!.push(item);
      }
      runs.sort((a, b) => a[0].x - b[0].x);
      for (let j = 1; j < runs.length; j++) {
        const a = runs[j - 1],
          b = runs[j];
        const rightA = a.at(-1)!.x + a.at(-1)!.w;
        const rightB = b.at(-1)!.x + b.at(-1)!.w;
        // Keep a numerator or short superscript before the lower
        // expression spanning it. Otherwise a click near the start of
        // the upper run can accidentally select the entire lower one.
        if (
          rightA >= rightB &&
          rightA - a[0].x > height &&
          a[0].y - b[0].y > 0.45 * height &&
          b[0].index < a[0].index
        )
          [runs[j - 1], runs[j]] = [b, a];
      }
      let at = first;
      for (const run of runs) for (const item of run) order[at++] = item;
    }
    start = end;
  }
}

export function assignPrefixes(order: Placed[]) {
  let prev: Placed | undefined;
  for (const a of order) {
    if (!prev) {
      a.prefix = "";
    } else if (a.line !== prev.line || a.col !== prev.col) {
      a.prefix = "\n";
    } else {
      const gap = a.x - prev.x - prev.w;
      const em = Math.min(prev.h, a.h);
      // Linked citation numbers often have a synthetic PDF space between
      // touching glyphs. Keep real spaces (including those after commas).
      const touchingCitation =
        gap <= 0.04 * em &&
        ((prev.item.str.endsWith("[") && /^\d/.test(a.item.str)) ||
          (/\d$/.test(prev.item.str) && /^[,\]]/.test(a.item.str)));
      a.prefix =
        !touchingCitation &&
        (a.spaceAfter === prev.index || gap > Math.max(1.2, em * 0.16))
          ? " "
          : "";
    }
    prev = a;
  }
}

// Fast multi-page running header & footer detector: samples up to 10 pages
// across the document and identifies top/bottom edge lines that repeat across
// >= 2 pages (handles both uniform and alternating odd/even ACM/IEEE/VLDB headers).
export async function detectRunningEdges(
  doc: PDFDocumentProxy,
  signal?: AbortSignal,
  readText: (page: PDFPageProxy) => Promise<TextContent> = (page) =>
    page.getTextContent(),
): Promise<RunningEdgeSignatures> {
  const headers = new Set<string>();
  const footers = new Set<string>();
  const total = doc.numPages;
  if (total < 2) return { headers, footers };

  const samplePages: number[] = [];
  if (total <= 10) {
    for (let p = 1; p <= total; p++) samplePages.push(p);
  } else {
    // Include both odd and even headers plus four evenly spaced samples.
    const set = new Set<number>([1, 2, 3, 4, 5, 6]);
    for (let k = 1; k <= 4; k++) {
      set.add(Math.min(total, Math.round((total * k) / 4)));
    }
    samplePages.push(...[...set].sort((a, b) => a - b));
  }

  const topCounts = new Map<string, Set<number>>();
  const botCounts = new Map<string, Set<number>>();

  for (const p of samplePages) {
    if (signal?.aborted) break;
    try {
      const page = await doc.getPage(p);
      if (signal?.aborted) break;
      const content = await readText(page);
      const v = page.getViewport({ scale: 1 });
      const items = placeTextItems(content.items, v, content.styles).filter(
        (a) => !a.rotated,
      );
      const rows = clusterRows(items);
      for (const row of rows) {
        const yPct = row[0].y / v.height;
        if (yPct > 0.115 && yPct < 0.885) continue;
        const text = row
          .map((a) => a.item.str)
          .join(" ")
          .trim();
        if (!text || text.length > 140) continue;
        const sig = normalizeEdgeSignature(text);
        if (!sig || sig === "#") continue;
        const bucket = yPct <= 0.115 ? topCounts : botCounts;
        if (!bucket.has(sig)) bucket.set(sig, new Set());
        bucket.get(sig)!.add(p);
      }
    } catch {}
  }

  for (const [sig, pages] of topCounts) {
    if (pages.size >= 2) headers.add(sig);
  }
  for (const [sig, pages] of botCounts) {
    if (pages.size >= 2) footers.add(sig);
  }
  return { headers, footers };
}
