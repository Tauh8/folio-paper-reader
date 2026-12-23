import type { Region } from "./layoutRegions";
import {
  assignPrefixes,
  normalizeEdgeSignature,
  orderNormalizedItems,
  type Gutter,
  type Placed,
  type RunningEdgeSignatures,
} from "./readingOrder.ts";

export type BodyOrderOptions = {
  pageNumber?: number;
  runningEdges?: RunningEdgeSignatures | null;
  reorder?: boolean;
  recognized?: boolean;
  gutter?: Gutter | null;
};

export type NormBox = [number, number, number, number];

export type ClassifiedCaption = {
  kind: "figure" | "table" | "chart";
  col: number;
  box: NormBox;
  lines: Placed[][];
};

export type ClassifiedFootnote = {
  col: number;
  box: NormBox;
  lines: Placed[][];
};

export type ClassifiedVisual = {
  kind: "figure" | "table" | "formula";
  col: number;
  box: NormBox;
  score: number;
  altText?: string;
  formulaTag?: string;
};

export type ClassifiedPage = {
  body: Placed[];
  captions: ClassifiedCaption[];
  footnotes: ClassifiedFootnote[];
  visuals: ClassifiedVisual[];
  bodyH: number;
  bodyFace: string;
  gutter: Gutter | null;
};

// A page can contain a local two-column section even when the rest is
// full-width. After removing a figure, there may be too little text on
// that side to re-detect the split from the remaining glyphs alone.
function regionGutter(regions: Region[], width: number): Gutter | null {
  const blocks = regions.filter(
    ([id, score, l, t, r, b]) =>
      [1, 2, 4, 8, 10, 18].includes(id) &&
      score >= 0.42 &&
      r - l > 0.18 &&
      b - t > 0.04,
  );
  const prose = (id: number) => id === 2 || id === 4 || id === 10;
  let best = 0;
  let gutter: Gutter | null = null;
  for (const [kind, score, , top, end, bottom] of blocks) {
    if (end < 0.4 || end > 0.52) continue;
    for (const [other, confidence, start, y0, , y1] of blocks) {
      if (!prose(kind) && !prose(other)) continue;
      if (
        start < 0.48 ||
        start > 0.6 ||
        start - end < 0.006 ||
        start - end > 0.13
      )
        continue;
      const overlap = Math.min(bottom, y1) - Math.max(top, y0);
      const weight = overlap * score * confidence;
      if (overlap < 0.033 || weight <= best) continue;
      best = weight;
      gutter = {
        left: end * width,
        right: start * width,
        split: ((end + start) * width) / 2,
      };
    }
  }
  return gutter;
}

// Keep filtered prose (in particular multi-line captions) available for a
// gesture starting there. It must never interleave with a normal body drag.
export function detailOrder(source: Placed[], body: Placed[]) {
  if (source.length === body.length) return [];
  const included = new Set(body.map((a) => a.index));
  const rows = new Map<string, Placed[]>();
  for (const a of source) {
    if (a.rotated || included.has(a.index)) continue;
    const key = a.col + ":" + a.line;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key)!.push(a);
  }
  const details: Placed[] = [];
  for (const row of rows.values()) {
    const text = row.map((a) => a.item.str).join("");
    if (/\p{L}{3}/u.test(text)) details.push(...row.map((a) => ({ ...a })));
  }
  assignPrefixes(details);
  return details;
}

function selectLineNumberRail(rail: Placed[], bodyItems: Placed[]): Placed[] {
  if (rail.length < 2) return [];
  const sorted = [...rail].sort((a, b) => a.y - b.y || a.x - b.x);
  const values = sorted.map((a) => Number.parseInt(a.item.str.trim(), 10));

  // Two-line tail at the end of a page/column: require consecutive integers (+1),
  // identical font & size, line-like spacing, and adjacent body text on both rows.
  if (sorted.length === 2) {
    const [a, b] = sorted;
    const dy = b.y - a.y;
    const h = Math.max(a.h, b.h, 1);
    if (
      values[1] !== values[0] + 1 ||
      a.item.fontName !== b.item.fontName ||
      Math.abs(a.h - b.h) > 0.5 ||
      dy < h * 0.5 ||
      dy > h * 4.5
    )
      return [];
    const nearBody = (item: Placed) =>
      bodyItems.some(
        (other) => Math.abs(other.y - item.y) <= Math.max(4, other.h),
      );
    return nearBody(a) && nearBody(b) ? sorted : [];
  }

  let pairs = 0,
    step1 = 0,
    step5 = 0,
    step10 = 0,
    smallInc = 0,
    nonInc = 0;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].y - sorted[i - 1].y <= 1) continue;
    pairs++;
    const diff = values[i] - values[i - 1];
    if (diff <= 0) nonInc++;
    else {
      if (diff === 1) step1++;
      if (diff === 5) step5++;
      if (diff === 10) step10++;
      if (diff <= 10) smallInc++;
    }
  }
  if (pairs < 2 || nonInc > 0) return [];
  const everyLine =
    step1 >= Math.max(2, Math.ceil(pairs * 0.6)) &&
    smallInc >= Math.max(2, Math.floor(pairs * 0.7));
  const everyFive =
    step5 >= Math.max(2, Math.ceil(pairs * 0.7)) &&
    values.every((v) => v % 5 === 0);
  const everyTen =
    step10 >= Math.max(2, Math.ceil(pairs * 0.7)) &&
    values.every((v) => v % 10 === 0);
  return everyLine || everyFive || everyTen ? sorted : [];
}

// Detect vertical margin line-number rails (ACL/EMNLP, NeurIPS, ICLR, CVPR, LaTeX lineno)
// outside the main body edges (and optionally inside a clean two-column center gutter).
export function marginLineNumbers(items: Placed[], width: number): Set<Placed> {
  const result = new Set<Placed>();
  if (!items.length || width <= 0) return result;

  const hasLetter = (s: string) => /[\p{L}]/u.test(s);
  let bodyRuns = items.filter(
    (a) => a.w >= width * 0.12 && hasLetter(a.item.str),
  );
  if (bodyRuns.length < 2) {
    bodyRuns = items.filter(
      (a) => a.w >= width * 0.05 && hasLetter(a.item.str),
    );
  }
  if (!bodyRuns.length) return result;

  const lefts = bodyRuns.map((a) => a.x).sort((a, b) => a - b);
  const rights = bodyRuns.map((a) => a.x + a.w).sort((a, b) => a - b);
  const bodyLeft = lefts[Math.floor(lefts.length * 0.08)];
  const bodyRight = rights[Math.floor((rights.length - 1) * 0.92)];
  const minGap = Math.max(4, width * 0.01);
  const railTol = Math.max(3, width * 0.015);

  const leftCandidates: Placed[] = [];
  const rightCandidates: Placed[] = [];
  const gutterCandidates: Placed[] = [];

  const col1Runs = bodyRuns.filter((a) => a.col === 1);
  const col2Runs = bodyRuns.filter((a) => a.col === 2);
  let gutterLeft = 0,
    gutterRight = 0;
  if (col1Runs.length >= 3 && col2Runs.length >= 3) {
    const c1Rights = col1Runs.map((a) => a.x + a.w).sort((a, b) => a - b);
    const c2Lefts = col2Runs.map((a) => a.x).sort((a, b) => a - b);
    const r = c1Rights[Math.floor((c1Rights.length - 1) * 0.9)];
    const l = c2Lefts[Math.floor(c2Lefts.length * 0.1)];
    if (l - r > width * 0.018) {
      gutterLeft = r;
      gutterRight = l;
    }
  }

  for (const a of items) {
    const raw = a.item.str.trim();
    if (!/^\d{1,5}$/.test(raw)) continue;
    if (a.w > width * 0.08) continue;
    if (a.x + a.w <= bodyLeft - minGap && a.x <= width * 0.22) {
      leftCandidates.push(a);
    } else if (a.x >= bodyRight + minGap && a.x + a.w >= width * 0.78) {
      rightCandidates.push(a);
    } else if (
      gutterRight > gutterLeft &&
      a.x >= gutterLeft + 1 &&
      a.x + a.w <= gutterRight - 1
    ) {
      gutterCandidates.push(a);
    }
  }

  const clusterAndSelect = (candidates: Placed[], minLen: number) => {
    const rails: Placed[][] = [];
    for (const a of candidates) {
      const target = rails.find((rail) => {
        const ref = rail[0];
        return (
          Math.abs(a.h - ref.h) <= Math.max(2, ref.h * 0.3) &&
          (Math.abs(a.x - ref.x) <= railTol ||
            Math.abs(a.x + a.w - (ref.x + ref.w)) <= railTol)
        );
      });
      if (target) target.push(a);
      else rails.push([a]);
    }
    for (const rail of rails) {
      if (rail.length < minLen) continue;
      for (const hit of selectLineNumberRail(rail, bodyRuns)) {
        result.add(hit);
      }
    }
  };

  clusterAndSelect(leftCandidates, 2);
  clusterAndSelect(rightCandidates, 2);
  clusterAndSelect(gutterCandidates, 4);
  return result;
}

function estimateBodyTypography(items: Placed[], width: number) {
  const heightWeights = new Map<number, number>();
  const faceWeights = new Map<string, number>();
  for (const a of items) {
    const len = a.item.str.trim().length;
    if (len < 12 || !/[A-Za-z\u4e00-\u9fff]/.test(a.item.str)) continue;
    if (a.w < width * 0.12) continue;
    const hBucket = Math.round(a.h * 2) / 2;
    heightWeights.set(hBucket, (heightWeights.get(hBucket) ?? 0) + len);
    const face = a.item.fontName || "";
    if (face) faceWeights.set(face, (faceWeights.get(face) ?? 0) + len);
  }
  let bodyH = 10,
    bestHWeight = 0;
  for (const [h, wt] of heightWeights) {
    if (wt > bestHWeight) {
      bestHWeight = wt;
      bodyH = h;
    }
  }
  let bodyFace = "",
    bestFaceWeight = 0;
  for (const [f, wt] of faceWeights) {
    if (wt > bestFaceWeight) {
      bestFaceWeight = wt;
      bodyFace = f;
    }
  }
  return { bodyH, bodyFace };
}

function isPointInside(
  x: number,
  y: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pad = 0.002,
) {
  return x >= x0 - pad && x <= x1 + pad && y >= y0 - pad && y <= y1 + pad;
}

function looksLikeBodyProseLine(
  line: Placed[],
  width: number,
  bodyH: number,
  bodyFace: string,
): boolean {
  const text = line
    .map((a) => a.item.str)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < 36) return false;
  if (
    /^(?:fig(?:ure)?\.?|table|algorithm|listing|acm|pvldb|©|this work|permission|http|doi)/i.test(
      text,
    )
  )
    return false;
  const x0 = Math.min(...line.map((a) => a.x));
  const x1 = Math.max(...line.map((a) => a.x + a.w));
  if (x1 - x0 < width * 0.28) return false;
  const maxH = Math.max(...line.map((a) => a.h));
  if (maxH < bodyH * 0.86 || maxH > bodyH * 1.18) return false;
  const words = (text.match(/[A-Za-z]{3,}/g) || []).length;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const digits = (text.match(/\d/g) || []).length;
  if (words < 6 && cjk < 12) return false;
  if (digits / text.length > 0.14) return false;
  if (!bodyFace) return true;
  const bodyChars = line
    .filter((a) => a.item.fontName === bodyFace)
    .reduce((acc, a) => acc + a.item.str.trim().length, 0);
  return bodyChars >= text.length * 0.45;
}

// A wrapped reference can begin a line with exactly the same "Figure 2."
// prefix as a caption. Look for continuity in this column before entering
// caption mode, which would otherwise also swallow subsequent lines.
function continuesParagraph(
  previous: Placed[] | undefined,
  line: Placed[],
  width: number,
  rejected: Set<Placed>,
) {
  if (!previous?.length || previous.every((a) => rejected.has(a))) return false;
  const prior = previous.reduce((a, b) => (a.w >= b.w ? a : b));
  const current = line.reduce((a, b) => (a.w >= b.w ? a : b));
  const h = prior.h;
  const gap = current.y - prior.y;
  if (
    gap < h * 0.72 ||
    gap > h * 1.64 ||
    Math.abs(h - current.h) > h * 0.12 ||
    Math.abs(previous[0].x - line[0].x) > h * 2.4
  )
    return false;
  const before = previous
    .map((a) => a.item.str)
    .join(" ")
    .trim();
  if (!/\p{L}{3}/u.test(before) || /[.!?。:：][)"’”\]]*$/.test(before))
    return false;
  const followsCue =
    /(?:\b(?:in|of|from|as|to|see|and|or|by|with|at|on|cf|compare|refer|shown|depicted)|[,，(（]|如|见|参见|所示)$/i.test(
      before,
    );
  const end = previous.at(-1)!;
  const sameFace = line.some((a) => a.item.fontName === prior.item.fontName);
  return (
    end.x + end.w - previous[0].x >= width * 0.22 &&
    (followsCue || (sameFace && before.length >= 30))
  );
}

const captionStart =
  /^(?:fig(?:ure)?\.?|tab(?:le)?\.?|chart|图|表)\s*(?:[A-Z]\.?\s*)?[\dIVX]+(?:\.[A-Za-z0-9]+)?(?:[\s]*[.:：]|\s+[-–—])/i;
const bareTableCaptionStart =
  /^(?:TABLE|Table)\s+(?:[IVX]{1,6}|[A-Z]?\d+(?:\.\d+)?)(?:\s*$|\s+[A-Z0-9“"‘'(])/;
const equationTagRe = /^\(\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)$/;
const punctAndEqTagRe =
  /^[,.;:·•]*\s*\(\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)$/;

// A diagram may be detected as several smaller images, leaving its labels
// between their edges. Only trust the PDF form when it has its own fonts,
// several compact labels, and a separate caption just below the drawing.
function captionedFigures(lines: Map<string, Placed[]>, bodyH: number) {
  const forms = new Map<readonly number[], Placed[]>();
  const captions: Placed[] = [];
  for (const row of lines.values()) {
    for (const a of row) {
      if (!a.form) continue;
      if (!forms.has(a.form)) forms.set(a.form, []);
      forms.get(a.form)!.push(a);
    }
    const first = row[0];
    if (
      /^(?:fig|图)/i.test(first.item.str.trim()) &&
      captionStart.test(
        row
          .map((a) => a.item.str)
          .join(" ")
          .trim(),
      )
    )
      captions.push(first);
  }
  const labels = new Set<Placed>();
  for (const [box, members] of forms) {
    const [l, t, r, b] = box;
    if (members.length < 3 || b - t < 3 * bodyH || r - l < 5 * bodyH) continue;
    if (
      !captions.some(
        (a) =>
          a.form !== box &&
          a.y > b &&
          a.y - b <= 3.5 * a.h &&
          a.x >= l - a.h &&
          a.x < (l + r) / 2,
      )
    )
      continue;
    // Full-page wrappers and paragraph-sized text must stay in reading order.
    if (
      members.some(
        (a) =>
          a.h >= bodyH * 0.9 &&
          a.w > (r - l) * 0.6 &&
          a.item.str.trim().length > 28,
      )
    )
      continue;
    const compact = members.filter(
      (a) => a.h < bodyH * 0.9 && a.w < (r - l) * 0.5,
    );
    if (compact.length < 3 || compact.length < members.length / 2) continue;
    for (const a of members) labels.add(a);
  }
  return labels;
}

// Precision-guarded body layout filter: excludes figures, charts, tables,
// headers/footers, rotated margin stamps, line numbers, and bounded captions
// WITHOUT deleting body prose misclassified by low-confidence layout boxes.
export function bodyOrder(
  items: Placed[],
  regions: Region[],
  width: number,
  height: number,
  options?: BodyOrderOptions,
) {
  return runBodyFilter(items, regions, width, height, options).body;
}

function itemsNormBox(
  lines: Placed[][],
  width: number,
  height: number,
): NormBox {
  let l = 1,
    t = 1,
    r = 0,
    b = 0;
  for (const row of lines) {
    for (const a of row) {
      l = Math.min(l, a.x / width);
      r = Math.max(r, (a.x + a.w) / width);
      t = Math.min(t, (a.y - a.h * 0.92) / height);
      b = Math.max(b, (a.y + a.h * 0.28) / height);
    }
  }
  return [Math.max(0, l), Math.max(0, t), Math.min(1, r), Math.min(1, b)];
}

function columnOfBox(box: NormBox, gutter: Gutter | null, width: number) {
  if (!gutter || width <= 0) return 0;
  const split = gutter.split / width;
  const gl = gutter.left / width;
  const gr = gutter.right / width;
  if (box[0] < gl - 0.015 && box[2] > gr + 0.015) return 0;
  return (box[0] + box[2]) / 2 < split ? 1 : 2;
}

function runBodyFilter(
  items: Placed[],
  regions: Region[],
  width: number,
  height: number,
  options?: BodyOrderOptions,
) {
  const rejected = new Set<Placed>();
  const chromeItems = new Set<Placed>();
  const footnoteItems = new Set<Placed>();
  const graphicItems = new Set<Placed>();
  const rawCaptions: ClassifiedCaption[] = [];
  const lineNumbers = marginLineNumbers(items, width);
  lineNumbers.forEach((a) => {
    rejected.add(a);
    chromeItems.add(a);
  });
  const hasHorizontalProse = items.some(
    (a) =>
      !a.rotated && a.item.str.trim().length >= 20 && /\p{L}/u.test(a.item.str),
  );

  // Always reject rotated vertical margin stamps (e.g. arXiv:2403.04871v1) and
  // rotated plot-axis labels inside or beside detected graphic/chart regions.
  for (const a of items) {
    if (a.rotatedMargin) {
      rejected.add(a);
      chromeItems.add(a);
      continue;
    }
    if (a.rotated) {
      const cx = (a.x + a.w / 2) / width,
        cy = a.y / height;
      const nearGraphic = regions.some(
        ([id, sc, l, t, r, b]) =>
          (id === 1 || id === 8 || id === 18) &&
          sc >= 0.45 &&
          isPointInside(cx, cy, l, t, r, b, 0.045),
      );
      // An isolated vertical axis label must not become the last line copied
      // between two pages. Keep vertical documents and labelled formulae.
      const isolatedLabel =
        hasHorizontalProse &&
        a.item.str.length < 48 &&
        !regions.some(
          ([id, score, l, t, r, b]) =>
            id === 7 && score >= 0.4 && isPointInside(cx, cy, l, t, r, b),
        );
      if (nearGraphic || isolatedLabel) {
        rejected.add(a);
        if (nearGraphic) graphicItems.add(a);
        else chromeItems.add(a);
      }
    }
  }

  const { bodyH, bodyFace } = estimateBodyTypography(items, width);

  // Pre-group items by (col, line) to evaluate line-level prose protection.
  const lineMap = new Map<string, Placed[]>();
  for (const a of items) {
    if (lineNumbers.has(a)) continue;
    const key = `${a.col}:${a.line}`;
    if (!lineMap.has(key)) lineMap.set(key, []);
    lineMap.get(key)!.push(a);
  }
  for (const label of captionedFigures(lineMap, bodyH)) {
    rejected.add(label);
    graphicItems.add(label);
  }
  const proseProtectedLines = new Set<string>();
  for (const [key, line] of lineMap) {
    // OCR already groups adjacent words into runs. A row of scattered
    // diagram labels must not gain prose protection by sharing a baseline.
    if (options?.recognized && !line.some((a) => a.w >= width * 0.23)) continue;
    if (looksLikeBodyProseLine(line, width, bodyH, bodyFace)) {
      proseProtectedLines.add(key);
    }
  }
  // Do not punch a hole in an otherwise continuous paragraph just because
  // a numeric or symbol-heavy row contains too few dictionary words.
  for (const col of [0, 1, 2]) {
    const rows = [...lineMap.values()].filter(
      (row) => row[0].col === col && !row[0].rotated,
    );
    for (let i = 1; i < rows.length - 1; i++) {
      const [before, row, after] = [rows[i - 1], rows[i], rows[i + 1]];
      const start = row[0];
      if (proseProtectedLines.has(col + ":" + start.line)) continue;
      const anchor = row.reduce((a, b) => (a.w > b.w ? a : b));
      const h = anchor.h;
      if (
        h < bodyH * 0.9 ||
        h > bodyH * 1.13 ||
        row.at(-1)!.x + row.at(-1)!.w - start.x < 0.22 * width
      )
        continue;
      if (
        ![before, after].every(
          (neighbor) =>
            Math.abs(neighbor[0].x - start.x) <= h * 1.6 &&
            neighbor.some(
              (a) =>
                a.item.fontName === anchor.item.fontName &&
                Math.abs(a.h - h) < h * 0.08 &&
                a.w > width * 0.1,
            ),
        )
      )
        continue;
      const dy = anchor.y - before[0].y;
      if (
        dy > h * 0.86 &&
        dy < h * 1.56 &&
        Math.abs(after[0].y - anchor.y - dy) < h * 0.2
      )
        proseProtectedLines.add(col + ":" + start.line);
    }
  }

  // Exclude LaTeX subfigure panel rows (e.g. "(a) SIFT1M Dataset  (b) Paper Dataset")
  // directly above a Figure caption before region filtering can hide the caption line.
  for (const col of [0, 1, 2]) {
    const colRows = [...lineMap.values()]
      .filter((row) => row[0].col === col && !row[0].rotated)
      .sort((a, b) => a[0].y - b[0].y);
    for (let i = 1; i < colRows.length; i++) {
      const row = colRows[i];
      const first = row[0];
      const text = row
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      if (
        !/^(?:fig(?:ure)?\.?|图)\s*[\dIVX]+(?:[\s]*[.:：]|\s+[-–—])/i.test(
          text,
        ) ||
        continuesParagraph(colRows[i - 1], row, width, rejected)
      )
        continue;
      let refY = first.y;
      for (let j = i - 1; j >= 0; j--) {
        const before = colRows[j];
        const gap = refY - before[0].y;
        if (gap <= 0 || gap > first.h * 2.8) break;
        const beforeText = before
          .map((a) => a.item.str)
          .join(" ")
          .trim();
        if (
          proseProtectedLines.has(`${col}:${before[0].line}`) ||
          continuesParagraph(colRows[j - 1], before, width, rejected) ||
          /[.!?;。]$/.test(beforeText) ||
          !/^\([a-z0-9ivx]+\)\s+\S/i.test(beforeText) ||
          before.some((a) => a.item.str.trim().length > 36)
        )
          break;
        before.forEach((a) => {
          rejected.add(a);
          graphicItems.add(a);
        });
        refY = before[0].y;
      }
    }
  }

  // PP-DocLayout-S label families:
  // Prose/text/formula: 0=paragraph_title, 2=text, 4=abstract, 7=formula, 10=reference, 14=algorithm
  // Graphic/non-body:   1=image, 8=table, 18=chart, 20=header_image, 21=footer_image
  // Margin/chrome:      3=number, 12=footnote, 13=header, 15=footer, 22=aside_text
  const proseLabels = new Set([0, 2, 4, 7, 10, 14]);
  const graphic = new Set([1, 8, 18, 20, 21]);
  const margin = new Set([3, 12, 13, 15, 22]);
  const strongProseBox = (cx: number, cy: number, score: number) =>
    regions.some(
      ([pid, pscore, pl, pt, pr, pb]) =>
        proseLabels.has(pid) &&
        pscore >= Math.max(0.55, score * 0.85) &&
        isPointInside(cx, cy, pl, pt, pr, pb, 0.004),
    );

  for (const [label, score, x0, y0, x1, y1] of regions) {
    if (!graphic.has(label) && !margin.has(label)) continue;

    // Confidence & geometric zone guards to eliminate false-positive layout boxes.
    if (label === 18 && score < 0.65) {
      const hasChartCaption = regions.some(
        ([id, sc, l, t, r]) =>
          (id === 6 || id === 17) &&
          sc >= 0.38 &&
          l < x1 + 0.04 &&
          r > x0 - 0.04 &&
          t >= y1 - 0.01 &&
          t - y1 <= 0.06,
      );
      if (!(score >= 0.44 && hasChartCaption)) continue;
    }
    if (graphic.has(label) && label !== 18 && score < 0.48) {
      // A figure/table caption aligned directly beside the box provides independent
      // evidence when the graphic/table itself has moderate confidence.
      const captionedGraphic =
        score >= 0.4 &&
        regions.some(
          ([id, sc, left, top, right, bottom]) =>
            sc >= 0.38 &&
            ((label === 8 &&
              id === 9 &&
              left < x1 + 0.04 &&
              right > x0 - 0.04 &&
              ((bottom <= y0 + 0.01 && y0 - bottom < 0.05) ||
                (top >= y1 - 0.01 && top - y1 < 0.05))) ||
              (label === 1 &&
                (id === 6 || id === 17) &&
                left < x1 + 0.04 &&
                right > x0 - 0.04 &&
                top >= y1 - 0.01 &&
                top - y1 < 0.06)),
        );
      if (!captionedGraphic) continue;
    }
    if (margin.has(label) && score < 0.42) continue;
    // Sparse last pages often have a single bibliography entry at the
    // normal body baseline. Only trust deeper headers if they recur.
    if (label === 13 && y0 > 0.09) continue;
    if ((label === 15 || label === 12) && y1 < 0.78) continue; // footer/footnote near bottom
    if (label === 3 && y0 > 0.14 && y1 < 0.86) continue; // page number near top/bottom edge
    if (label === 22 && x1 > 0.13 && x0 < 0.87) continue; // aside_text near left/right edge

    // Display math can also be classified as an image. Prefer the formula box.
    const containedFormula =
      graphic.has(label) &&
      regions.some(
        ([id, confidence, l, t, r, b]) =>
          id === 7 &&
          confidence >= score * 0.8 &&
          Math.abs(l - x0) +
            Math.abs(r - x1) +
            Math.abs(t - y0) +
            Math.abs(b - y1) <
            0.12,
      );
    if (containedFormula) continue;

    for (const a of items) {
      const cx = (a.x + a.w / 2) / width,
        cy = (a.y - a.h * 0.33) / height;
      if (!isPointInside(cx, cy, x0, y0, x1, y1)) {
        // OCR legends can extend beyond a plot's bounds. Require overlap
        // with the graphic and a smaller font than the surrounding prose.
        if (!(
          options?.recognized &&
          graphic.has(label) &&
          a.h < bodyH * 0.8 &&
          a.w < width * 0.12 &&
          cy >= y0 &&
          cy <= y1 &&
          a.x / width < x1 &&
          (a.x + a.w) / width > x0
        ))
          continue;
      }

      if (graphic.has(label)) {
        // Never delete a span that ALSO lies inside a higher-confidence prose/formula box.
        if (strongProseBox(cx, cy, score)) continue;

        // Never delete continuous body-font prose lines misclassified as chart/image
        // (allow confident tables >= 0.62 to still filter table content rows).
        const key = `${a.col}:${a.line}`;
        if (proseProtectedLines.has(key) && !(label === 8 && score >= 0.62)) {
          continue;
        }
      }
      if (label === 13 && options?.pageNumber === 1) {
        // Never let a Page 1 header box delete the document's main title.
        const isPage1Title =
          a.h >= bodyH * 1.12 ||
          regions.some(
            ([pid, psc, pl, pt, pr, pb]) =>
              pid === 11 &&
              psc >= 0.3 &&
              isPointInside(cx, cy, pl, pt, pr, pb, 0.008),
          );
        if (isPage1Title) continue;
      }
      if (label === 12) {
        // Real footnotes are noticeably smaller than body prose; never let an
        // oversized footnote box clip the last body prose line right above it.
        const key = `${a.col}:${a.line}`;
        if (
          proseProtectedLines.has(key) &&
          lineMap.get(key)?.some((part) => part.h >= 0.94 * bodyH)
        )
          continue;
      }
      rejected.add(a);
      if (label === 12) footnoteItems.add(a);
      else if (label === 1 || label === 8 || label === 18) graphicItems.add(a);
      else chromeItems.add(a);
    }
  }

  const runningEdges = options?.runningEdges;

  for (const col of [0, 1, 2]) {
    // A number from a neighboring table can sit halfway between two
    // baselines of a sentence. Excluded ink is never a prose neighbor.
    const lines = Array.from(lineMap.values())
      .filter((row) => row[0].col === col)
      .map((row) => row.filter((a) => !rejected.has(a)))
      .filter((row) => row.length > 0);
    let license = false,
      metadata = false;
    let previousEnded = true;
    let captionFont = "",
      prevY = 0,
      captionHeight = 0;
    let captionFaces = new Set<string>();
    let activeCaption: ClassifiedCaption | null = null;
    const flushCaption = () => {
      if (activeCaption && activeCaption.lines.length) {
        activeCaption.box = itemsNormBox(activeCaption.lines, width, height);
        rawCaptions.push(activeCaption);
      }
      activeCaption = null;
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const first = line[0];
      const maxH = Math.max(...line.map((a) => a.h));
      const yPct = first.y / height;
      const s = line
        .map((a) => a.item.str)
        .join(" ")
        .trim();

      // Document-level repeating running header/footer & standalone edge page numbers.
      const sig = normalizeEdgeSignature(s);
      const isRunningHeader =
        yPct <= 0.115 &&
        ((runningEdges?.headers.has(sig) ?? false) ||
          /^(?:\d{1,5}|page\s+\d+|第\s*\d+\s*页)$/i.test(s) ||
          (yPct <= 0.025 && s.length <= 16));
      const isRunningFooter =
        yPct >= 0.885 &&
        ((runningEdges?.footers.has(sig) ?? false) ||
          /^(?:\d{1,5}|page\s+\d+(?:\s*of\s*\d+)?|第\s*\d+\s*(?:\/\s*\d+\s*)?[页⻚])$/i.test(
            s,
          ));

      const isTrailingPageNumber =
        i === lines.length - 1 &&
        yPct >= 0.68 &&
        (prevY === 0 || first.y - prevY >= bodyH * 1.65) &&
        /^(?:[-–—]\s*)?\d{1,4}(?:\s*[-–—])?$/.test(s) &&
        (() => {
          const cx =
            (first.x + line.at(-1)!.x + line.at(-1)!.w) /
            2 /
            Math.max(1, width);
          const n = Number.parseInt(s.replace(/\D/g, ""), 10);
          const pg = options?.pageNumber;
          return cx >= 0.34 && cx <= 0.66 && (!pg || Math.abs(n - pg) <= 2);
        })();

      if (isRunningHeader || isRunningFooter || isTrailingPageNumber) {
        flushCaption();
        line.forEach((a) => {
          rejected.add(a);
          chromeItems.add(a);
        });
        prevY = first.y;
        continue;
      }

      if (
        /^(?:PVLDB|ACM) (?:Reference Format|Artifact Availability)\b/i.test(s)
      )
        metadata = true;
      else if (
        metadata &&
        (/^(?:[0-9]+(?:\.[0-9]+)*\s+)?(?:introduction|background|preliminaries|overview|related work|problem|motivation)\b/i.test(
          s,
        ) ||
          /^\d+(?:\.\d+)*\s+[A-Z]/.test(s) ||
          /^abstract$/i.test(s) ||
          first.y - prevY > Math.max(16, maxH * 2.2) ||
          (maxH >= bodyH * 0.96 && maxH > 8.2 && s.length > 40))
      )
        metadata = false;

      if (license && (maxH > 8.2 || first.y - prevY > 2.2 * first.h))
        license = false;
      if (
        /^(?:this work is licensed|permission to make digital|©\s?\d{4})/i.test(
          s,
        ) &&
        first.y > height * 0.65
      )
        license = true;

      const lineCx =
        (first.x + line.at(-1)!.x + line.at(-1)!.w) / 2 / Math.max(1, width);
      const nearTableForCaption =
        bareTableCaptionStart.test(s) &&
        (regions.some(
          ([id, sc, l, t, r, b]) =>
            (id === 9 &&
              sc >= 0.34 &&
              first.x / width < r + 0.02 &&
              (line.at(-1)!.x + line.at(-1)!.w) / width > l - 0.02 &&
              yPct >= t - 0.02 &&
              yPct <= b + 0.02) ||
            (id === 8 &&
              sc >= 0.42 &&
              first.x / width < r + 0.06 &&
              (line.at(-1)!.x + line.at(-1)!.w) / width > l - 0.06 &&
              Math.min(Math.abs(t - yPct), Math.abs(yPct - b)) <= 0.14),
        ) ||
          (s === s.toUpperCase() && /[A-Z]{4}/.test(s)) ||
          (maxH < bodyH * 0.94 && lineCx > 0.12));

      if (
        (captionStart.test(s) || nearTableForCaption) &&
        !continuesParagraph(lines[i - 1], line, width, rejected)
      ) {
        flushCaption();
        captionFont = first.item.fontName;
        captionFaces = new Set(line.map((a) => a.item.fontName));
        captionHeight = first.h;
        const captionKind: ClassifiedCaption["kind"] =
          /^(?:tab(?:le)?\.?|表)\b/i.test(s)
            ? "table"
            : regions.some(
                  ([id, sc, l, t, r, b]) =>
                    id === 17 &&
                    sc >= 0.4 &&
                    first.x / width < r &&
                    (first.x + first.w) / width >= l &&
                    first.y / height >= t &&
                    first.y / height <= b + 0.004,
                )
              ? "chart"
              : "figure";
        activeCaption = {
          kind: captionKind,
          col,
          box: [0, 0, 0, 0],
          lines: [line],
        };
        const image = regions
          .filter(
            ([id, sc, l, , r, b]) =>
              graphic.has(id) &&
              sc >= 0.48 &&
              first.x / width < r &&
              (line.at(-1)!.x + line.at(-1)!.w) / width > l &&
              b * height <= first.y + first.h &&
              first.y - b * height < first.h * 5,
          )
          .sort((a, b) => b[5] - a[5])[0];
        if (image) {
          for (let j = i - 1; j >= 0; j--) {
            const before = lines[j],
              y = before[0].y;
            if (
              y < image[3] * height - 2.5 * first.h ||
              proseProtectedLines.has(`${col}:${before[0].line}`) ||
              // A short last line directly above a figure may be only
              // one word. Respect both layout evidence and the sentence.
              before.some((a) =>
                strongProseBox(
                  (a.x + a.w / 2) / width,
                  (a.y - a.h * 0.33) / height,
                  image[1],
                ),
              ) ||
              continuesParagraph(lines[j - 1], before, width, rejected) ||
              before.some((a) => a.item.str.trim().length > 28)
            )
              break;
            before.forEach((a) => {
              rejected.add(a);
              graphicItems.add(a);
            });
          }
        }
      } else if (captionFont) {
        const withinCaption = regions.some(
          ([id, sc, l, t, r, b]) =>
            [6, 9, 17].includes(id) &&
            sc >= 0.36 &&
            first.x / width < r + 0.01 &&
            (first.x + first.w) / width >= l - 0.01 &&
            first.y / height >= t - 0.005 &&
            first.y / height <= b + 0.012,
        );
        const lineKey = `${col}:${first.line}`;
        const sameCaptionStyle =
          (captionHeight < bodyH * 0.94 &&
            captionFaces.has(first.item.fontName) &&
            Math.abs(maxH - captionHeight) < captionHeight * 0.12) ||
          (activeCaption?.kind === "table" &&
            s === s.toUpperCase() &&
            /[A-Z]{3}/.test(s) &&
            first.y - prevY <= captionHeight * 1.7);
        const backToBodyProse =
          proseProtectedLines.has(lineKey) &&
          maxH >= bodyH * 0.94 &&
          (!withinCaption || first.y - prevY > captionHeight * 1.35);
        const maxGap = withinCaption
          ? captionHeight * 1.72
          : captionHeight * 1.48;
        if (
          backToBodyProse ||
          (!withinCaption && !sameCaptionStyle && previousEnded) ||
          (!withinCaption &&
            !sameCaptionStyle &&
            first.item.fontName !== captionFont &&
            first.h >= captionHeight * 0.88) ||
          first.y - prevY > maxGap ||
          first.h > captionHeight * 1.18
        ) {
          captionFont = "";
          flushCaption();
        } else if (activeCaption) {
          for (const a of line) captionFaces.add(a.item.fontName);
          activeCaption.lines.push(line);
        }
      }
      if (
        license ||
        metadata ||
        captionFont ||
        (/^\d{1,5}$/.test(s) && first.y > height * 0.92)
      ) {
        line.forEach((a) => {
          rejected.add(a);
          if (!captionFont) chromeItems.add(a);
        });
      }
      previousEnded = /[.!?。][)"’”\]]*$/.test(s);
      prevY = first.y;
    }
    flushCaption();
  }

  // A page's source layout is cached and reused for zoom and mode changes.
  // Re-clustering rewrites line, column and prefix. Never write those back
  // into the partially filtered source rows.
  const kept = items.filter((a) => !rejected.has(a)).map((a) => ({ ...a }));
  const resolvedGutter = options?.gutter ?? regionGutter(regions, width);

  // Re-run geometric reading-order pass on clean body items so that rejected
  // figure/table/chart labels can never leave behind a phantom premature column flush.
  if (options?.reorder && kept.length) {
    const reordered = orderNormalizedItems(
      kept,
      width,
      height,
      options.pageNumber ?? 2,
      resolvedGutter,
    );
    return {
      body: reordered.order,
      rawCaptions,
      footnoteItems,
      graphicItems,
      chromeItems,
      lineMap,
      proseProtectedLines,
      bodyH,
      bodyFace,
      gutter: reordered.gutter ?? resolvedGutter,
      strongProseBox,
    };
  }

  assignPrefixes(kept);
  return {
    body: kept,
    rawCaptions,
    footnoteItems,
    graphicItems,
    chromeItems,
    lineMap,
    proseProtectedLines,
    bodyH,
    bodyFace,
    gutter: resolvedGutter,
    strongProseBox,
  };
}

// Structured page classification sharing the exact body/header/footer/caption/
// footnote/column rules of `bodyOrder`, plus merged visual regions for Markdown
// conversion and full-text translation.
export function classifyPage(
  items: Placed[],
  regions: Region[],
  width: number,
  height: number,
  options?: BodyOrderOptions,
): ClassifiedPage {
  const result = runBodyFilter(items, regions, width, height, {
    ...options,
    reorder: true,
  });
  const {
    rawCaptions,
    footnoteItems,
    graphicItems,
    chromeItems,
    lineMap,
    bodyH,
    bodyFace,
    gutter,
    strongProseBox,
  } = result;

  // Recover any captions swallowed by an oversized graphic/table layout box
  // when PP-DocLayout-S also predicted a caption region (6=figure_title, 9=table_title, 17=chart_title).
  const captions: ClassifiedCaption[] = [...rawCaptions];
  const captionItemSet = new Set<Placed>();
  for (const c of captions) {
    for (const row of c.lines) for (const a of row) captionItemSet.add(a);
  }
  for (const [id, score, x0, y0, x1, y1] of regions) {
    if (![6, 9, 17].includes(id) || score < 0.38) continue;
    const rows: Placed[][] = [];
    for (const row of lineMap.values()) {
      const members = row.filter((a) => {
        if (captionItemSet.has(a) || chromeItems.has(a) || a.rotated)
          return false;
        const cx = (a.x + a.w / 2) / width;
        const cy = (a.y - a.h * 0.33) / height;
        return isPointInside(cx, cy, x0, y0, x1, y1, 0.006);
      });
      if (members.length) rows.push(members);
    }
    if (!rows.length) continue;
    rows.sort((a, b) => a[0].y - b[0].y || a[0].x - b[0].x);
    const firstText = rows[0]
      .map((a) => a.item.str)
      .join(" ")
      .trim();
    if (
      !captionStart.test(firstText) &&
      !(id === 9 && bareTableCaptionStart.test(firstText))
    )
      continue;
    const box = itemsNormBox(rows, width, height);
    const overlapsExisting = captions.some(
      (c) =>
        Math.min(c.box[2], box[2]) > Math.max(c.box[0], box[0]) &&
        Math.min(c.box[3], box[3]) > Math.max(c.box[1], box[1]),
    );
    if (overlapsExisting) continue;
    for (const row of rows) for (const a of row) captionItemSet.add(a);
    captions.push({
      kind:
        id === 9 || /^(?:tab(?:le)?\.?|表)\b/i.test(firstText)
          ? "table"
          : id === 17
            ? "chart"
            : "figure",
      col: columnOfBox(box, gutter, width),
      box,
      lines: rows,
    });
  }

  // Absorb trailing short last lines of full-width (`col=0`) captions that were
  // placed into `col=1` by reading-order column assignment (e.g. a 1-word final
  // line like "setup." directly under a full-width "Table 3: ..." caption).
  const bodyByCol1Lines = [...lineMap.values()]
    .filter((row) => row[0].col === 1 && !row[0].rotated)
    .map((row) =>
      row.filter(
        (a) =>
          !captionItemSet.has(a) &&
          !chromeItems.has(a) &&
          !graphicItems.has(a) &&
          !footnoteItems.has(a),
      ),
    )
    .filter((row) => row.length > 0)
    .sort((a, b) => a[0].y - b[0].y);

  for (const cap of captions) {
    if (cap.col !== 0 || !cap.lines.length) continue;
    let lastRow = cap.lines.at(-1)!;
    const capH = Math.max(...lastRow.map((a) => a.h));
    const capLeft = Math.min(...cap.lines.map((r) => r[0].x));
    const capRight = Math.max(
      ...cap.lines.map((r) => r.at(-1)!.x + r.at(-1)!.w),
    );
    const capFonts = new Set(cap.lines.flat().map((a) => a.item.fontName));
    for (const cand of bodyByCol1Lines) {
      if (cand.some((a) => captionItemSet.has(a))) continue;
      const dy = cand[0].y - lastRow[0].y;
      if (dy <= 0 || dy > Math.max(capH * 1.75, bodyH * 1.9)) continue;
      const candLeft = cand[0].x;
      const candRight = cand.at(-1)!.x + cand.at(-1)!.w;
      const candMaxH = Math.max(...cand.map((a) => a.h));
      const candText = cand
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      const prevText = lastRow
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      const prevEnded = /[.!?。][)"’”\]]*$/.test(prevText);
      const sameStyle =
        candMaxH <= capH * 1.08 &&
        cand.some((a) => capFonts.has(a.item.fontName));
      const alignedUnder =
        Math.abs(candLeft - capLeft) <= bodyH * 2.4 ||
        (candLeft >= capLeft - bodyH && candRight <= capRight + bodyH);
      const startsHeading =
        /^(?:\d+(?:\.\d+)*|[IVX]+)\s+[A-Z]/.test(candText) ||
        captionStart.test(candText);
      if (
        alignedUnder &&
        sameStyle &&
        !startsHeading &&
        (!prevEnded || candText.length <= 45)
      ) {
        cap.lines.push(cand);
        for (const a of cand) captionItemSet.add(a);
        lastRow = cand;
      }
    }
    cap.box = itemsNormBox(cap.lines, width, height);
  }

  // Group footnote items into clean per-column footnote blocks. Also detect
  // column-bottom small-font blocks (footnotes as well as IEEE/ACM/Springer
  // manuscript, funding, affiliation, and copyright footers) bottom-up so they
  // never split cross-column body sentences. Semantic translation filtering then
  // translates genuine footnotes while skipping publisher/header/footer chrome.
  const footnoteMarker =
    /^(?:\d{1,2}\s+[A-Z\u4e00-\u9fff]|[∗*†‡§]\s*\S|https?:\/\/)/;
  const refSectionRe =
    /^(?:(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+)?(?:references|bibliography|works\s+cited|acknowledg(?:e)?ments?|appendix|biograph(?:y|ies)|参考文献|致谢|附录)\s*$/i;
  const refEntryStartRe = /^\[\d{1,4}\]\s+\S/;
  const bottomFooterCueRe =
    /^(?:manuscript\s+received|received\s+|accepted\s+|date\s+of\s+(?:publication|current\s+version)|this\s+work\s+was\s+supported|the\s+authors?\s+(?:are|is)\s+with|corresponding\s+author|digital\s+object\s+identifier|doi[:\s]|issn[:\s]|isbn[:\s]|©|copyright\b|published\s+(?:as|in|by)|preprint\b|proceedings\s+of|authorized\s+licensed|color\s+versions?\s+of|author(?:'s|s')\s+address|e-?mail[:\s]|收稿日期|基金项目|作者简介|通讯作者|通信作者)/i;
  const inReferenceBox = (row: Placed[]) => {
    const cx =
      (row[0].x + row.at(-1)!.x + row.at(-1)!.w) / 2 / Math.max(1, width);
    const cy = (row[0].y - row[0].h * 0.35) / Math.max(1, height);
    return regions.some(
      ([id, score, l, t, r, b]) =>
        id === 10 && score >= 0.45 && isPointInside(cx, cy, l, t, r, b, 0.008),
    );
  };
  const recoveredFootnotes = new Set<Placed>(footnoteItems);
  const bodyIndexes = new Set(result.body.map((a) => a.index));
  for (const col of [0, 1, 2]) {
    const colRows = [...lineMap.values()]
      .filter((r) => r[0].col === col && !r[0].rotated)
      .map((r) => r.filter((a) => bodyIndexes.has(a.index)))
      .filter((r) => r.length > 0)
      .sort((a, b) => a[0].y - b[0].y);
    if (!colRows.length) continue;

    // 1. Bottom-up contiguous small-font tail detection.
    const lastRow = colRows.at(-1)!;
    const lastMaxH = Math.max(...lastRow.map((a) => a.h));
    if (lastRow[0].y / height >= 0.76 && lastMaxH <= bodyH * 0.9) {
      let k = colRows.length - 1;
      while (k >= 0) {
        const row = colRows[k];
        const maxH = Math.max(...row.map((a) => a.h));
        const yPct = row[0].y / height;
        const text = row
          .map((a) => a.item.str)
          .join(" ")
          .trim();
        if (
          maxH > bodyH * 0.9 ||
          yPct < 0.48 ||
          captionStart.test(text) ||
          bareTableCaptionStart.test(text) ||
          refEntryStartRe.test(text) ||
          refSectionRe.test(text) ||
          inReferenceBox(row)
        ) {
          break;
        }
        k--;
      }
      const tailStart = k + 1;
      if (tailStart < colRows.length) {
        const tail = colRows.slice(tailStart);
        const firstRow = tail[0];
        const firstText = firstRow
          .map((a) => a.item.str)
          .join(" ")
          .trim();
        const above = tailStart > 0 ? colRows[tailStart - 1] : undefined;
        const aboveText = above
          ? above
              .map((a) => a.item.str)
              .join(" ")
              .trim()
          : "";
        const aboveMaxH = above ? Math.max(...above.map((a) => a.h)) : 0;
        const gap = above ? firstRow[0].y - above[0].y : 999;
        const aboveIsSection = above ? refSectionRe.test(aboveText) : false;
        const strictSmaller = tail.every(
          (r) => Math.max(...r.map((a) => a.h)) <= bodyH * 0.88,
        );
        const looksLikeBottomBlock =
          !aboveIsSection &&
          ((footnoteMarker.test(firstText) && gap >= bodyH * 1.35) ||
            (bottomFooterCueRe.test(firstText) && gap >= bodyH * 1.15) ||
            (above !== undefined &&
              aboveMaxH >= bodyH * 0.92 &&
              strictSmaller &&
              gap >= bodyH * 1.6 &&
              firstRow[0].y / height >= 0.54 &&
              !/^(?:\d+(?:\.\d+)*|[IVX]+)\s+[A-Z]/.test(firstText)));
        if (looksLikeBottomBlock) {
          for (const row of tail) {
            for (const a of row) recoveredFootnotes.add(a);
          }
        }
      }
    }

    // 2. Classic marker-triggered bottom footnote scan (y >= 0.78) as fallback.
    let inBottomFootnote = false;
    for (let i = 0; i < colRows.length; i++) {
      const row = colRows[i];
      const first = row[0];
      const maxH = Math.max(...row.map((a) => a.h));
      const yPct = first.y / height;
      const text = row
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      if (yPct < 0.78 || maxH >= bodyH * 0.9) {
        inBottomFootnote = false;
        continue;
      }
      const prev = colRows[i - 1];
      const gap = prev ? first.y - prev[0].y : 999;
      if (
        !inBottomFootnote &&
        gap >= bodyH * 1.45 &&
        (footnoteMarker.test(text) || bottomFooterCueRe.test(text)) &&
        !captionStart.test(text) &&
        !refEntryStartRe.test(text) &&
        !inReferenceBox(row)
      ) {
        inBottomFootnote = true;
      }
      if (inBottomFootnote) {
        for (const a of row) recoveredFootnotes.add(a);
      }
    }
  }

  const footnotes: ClassifiedFootnote[] = [];
  for (const col of [0, 1, 2]) {
    const rows: Placed[][] = [];
    for (const row of lineMap.values()) {
      if (row[0].col !== col || row[0].rotated) continue;
      const members = row.filter(
        (a) =>
          recoveredFootnotes.has(a) &&
          !chromeItems.has(a) &&
          !captionItemSet.has(a),
      );
      if (members.length) rows.push(members);
    }
    rows.sort((a, b) => a[0].y - b[0].y || a[0].x - b[0].x);
    const colMinX = rows.length ? Math.min(...rows.map((r) => r[0].x)) : 0;
    let current: Placed[][] = [];
    const flushFootnote = () => {
      if (!current.length) return;
      const text = current
        .map((r) => r.map((a) => a.item.str).join(" "))
        .join(" ")
        .trim();
      if (text.length >= 4 && !/^\d{1,5}$/.test(text)) {
        const box = itemsNormBox(current, width, height);
        footnotes.push({ col, box, lines: current });
      }
      current = [];
    };
    for (const row of rows) {
      const text = row
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      const prev = current.at(-1);
      const prevText = prev
        ? prev
            .map((a) => a.item.str)
            .join(" ")
            .trim()
        : "";
      const prevEnded = /[.!?。][)"’”\]]*$/.test(prevText);
      const indentedNewPara =
        prevEnded && row[0].x - colMinX >= Math.max(4, row[0].h * 0.75);
      const startsNew =
        prev &&
        (row[0].y - prev[0].y > Math.max(prev[0].h, row[0].h) * 2.1 ||
          /^(?:\d{1,2}\s+[A-Z\u4e00-\u9fff]|[∗*†‡§]\s*\S)/.test(text) ||
          (prevEnded &&
            /^(?:©|copyright\b|digital\s+object\s+identifier|doi[:\s])/i.test(
              text,
            )) ||
          indentedNewPara);
      if (startsNew) flushFootnote();
      current.push(row);
    }
    flushFootnote();
  }

  // Exclude any heuristically recovered footnote items and recovered caption items
  // from the body prose list for Markdown output.
  const excludeForMarkdown = new Set<number>();
  for (const a of recoveredFootnotes) excludeForMarkdown.add(a.index);
  for (const a of captionItemSet) excludeForMarkdown.add(a.index);

  // Collect visual regions (figures, charts, tables, complex display equations).
  type RawVisual = {
    kind: "figure" | "table" | "formula";
    box: NormBox;
    score: number;
  };
  const rawVisuals: RawVisual[] = [];
  const headerFooterVisuals = regions.filter(
    ([id, sc]) => (id === 20 || id === 21) && sc >= 0.42,
  );
  for (const [label, score, x0, y0, x1, y1] of regions) {
    const isFig = label === 1 && score >= 0.42;
    const isChart = label === 18 && score >= 0.5;
    const isTable =
      label === 8 &&
      (score >= 0.45 ||
        (score >= 0.36 &&
          captions.some(
            (c) =>
              c.kind === "table" &&
              Math.min(c.box[2], x1) > Math.max(c.box[0], x0) &&
              Math.abs(y0 - c.box[3]) < 0.05,
          )));
    if (!isFig && !isChart && !isTable) continue;
    const box: NormBox = [
      Math.max(0, x0),
      Math.max(0, y0),
      Math.min(1, x1),
      Math.min(1, y1),
    ];
    if (box[2] - box[0] < 0.06 || box[3] - box[1] < 0.03) continue;
    // Skip header/footer logos or decorative edge strips.
    if (box[3] <= 0.08 || box[1] >= 0.93) continue;
    if (
      headerFooterVisuals.some(
        ([, , l, t, r, b]) =>
          Math.min(box[2], r) > Math.max(box[0], l) &&
          Math.min(box[3], b) > Math.max(box[1], t),
      )
    )
      continue;
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    if (strongProseBox(cx, cy, score) && !(isTable && score >= 0.72)) continue;
    // Prefer formula region over image misclassification.
    if (
      regions.some(
        ([id, conf, l, t, r, b]) =>
          id === 7 &&
          conf >= score * 0.8 &&
          Math.abs(l - box[0]) +
            Math.abs(r - box[2]) +
            Math.abs(t - box[1]) +
            Math.abs(b - box[3]) <
            0.12,
      )
    )
      continue;
    rawVisuals.push({
      kind: isTable ? "table" : "figure",
      box,
      score,
    });
  }

  // Body lines normalized bounds for checking whether prose sits between two panels.
  const bodyForProse = result.body.filter(
    (a) => !excludeForMarkdown.has(a.index) && !a.rotated,
  );
  const bodyLinesNorm: NormBox[] = [];
  {
    const grouped = new Map<string, Placed[]>();
    for (const a of bodyForProse) {
      const k = `${a.col}:${a.line}`;
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k)!.push(a);
    }
    for (const row of grouped.values()) {
      const text = row
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      if (text.length < 16) continue;
      bodyLinesNorm.push(itemsNormBox([row], width, height));
    }
  }

  const proseBetween = (a: NormBox, b: NormBox) => {
    const left = Math.min(a[0], b[0]);
    const right = Math.max(a[2], b[2]);
    const yLo = Math.min(a[3], b[3]);
    const yHi = Math.max(a[1], b[1]);
    if (yHi <= yLo) return false;
    const hasProse = bodyLinesNorm.some((p) => {
      const py = (p[1] + p[3]) / 2;
      const hOverlap =
        Math.min(p[2], right) - Math.max(p[0], left) >
        Math.min(p[2] - p[0], right - left) * 0.25;
      return hOverlap && py > yLo && py < yHi;
    });
    if (hasProse) return true;
    // Never merge two separate figures/charts across an intervening caption!
    return captions.some((c) => {
      const cy = (c.box[1] + c.box[3]) / 2;
      const hOverlap =
        Math.min(c.box[2], right + 0.04) - Math.max(c.box[0], left - 0.04) > 0;
      return hOverlap && cy > yLo - 0.005 && cy < yHi + 0.005;
    });
  };

  // Merge adjacent multi-panel subfigures AND deduplicate nested/overlapping table boxes.
  const merged: RawVisual[] = [];
  for (const v of rawVisuals.sort(
    (a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0],
  )) {
    const vCol = columnOfBox(v.box, gutter, width);
    const vArea = Math.max(1e-6, (v.box[2] - v.box[0]) * (v.box[3] - v.box[1]));
    const match = merged.find((m) => {
      if (m.kind !== v.kind) return false;
      const mCol = columnOfBox(m.box, gutter, width);
      if (mCol !== 0 && vCol !== 0 && mCol !== vCol) return false;
      const interW = Math.max(
        0,
        Math.min(m.box[2], v.box[2]) - Math.max(m.box[0], v.box[0]),
      );
      const interH = Math.max(
        0,
        Math.min(m.box[3], v.box[3]) - Math.max(m.box[1], v.box[1]),
      );
      const interArea = interW * interH;
      const mArea = Math.max(
        1e-6,
        (m.box[2] - m.box[0]) * (m.box[3] - m.box[1]),
      );
      // Deduplicate nested / heavily overlapping boxes of the same kind (e.g. half-table inside full-table).
      if (interArea / Math.min(vArea, mArea) >= 0.6) return true;
      if (m.kind !== "figure") return false;
      const hGap = Math.max(m.box[0] - v.box[2], v.box[0] - m.box[2]);
      const vGap = Math.max(m.box[1] - v.box[3], v.box[1] - m.box[3]);
      const sideBySide = vGap <= 0.015 && hGap <= 0.075;
      const stacked = hGap <= 0.02 && vGap <= 0.065;
      if (!sideBySide && !stacked) return false;
      return !proseBetween(m.box, v.box);
    });
    if (match) {
      match.box = [
        Math.min(match.box[0], v.box[0]),
        Math.min(match.box[1], v.box[1]),
        Math.max(match.box[2], v.box[2]),
        Math.max(match.box[3], v.box[3]),
      ];
      match.score = Math.max(match.score, v.score);
    } else {
      merged.push({ ...v, box: [...v.box] as NormBox });
    }
  }

  // Refine figure/table crop boxes using paired captions: merge multiple boxes
  // sitting directly above a single figure caption, include subfigure callout text
  // between the graphic and caption, and trim caption text strictly out of the crop.
  const graphicNormItems = [...graphicItems].map((a) => ({
    a,
    box: itemsNormBox([[a]], width, height),
  }));
  for (const cap of captions) {
    if (cap.kind === "table") {
      // Trim table box so it does not include the table caption above/below, AND
      // if PP-DocLayout-S started the table box at \midrule (leaving compact table
      // column-header rows sitting directly between the caption and the table box),
      // expand the table box upward to capture those header rows cleanly!
      for (const v of merged) {
        if (v.kind !== "table") continue;
        const hOverlap =
          Math.min(v.box[2], cap.box[2] + 0.04) -
          Math.max(v.box[0], cap.box[0] - 0.04);
        if (hOverlap <= 0) continue;
        if (cap.box[1] <= v.box[1] + 0.03 && cap.box[3] < v.box[3] - 0.02) {
          const gapAbove = v.box[1] - cap.box[3];
          if (gapAbove > 0.008 && gapAbove <= 0.095) {
            const minX = Math.min(v.box[0], cap.box[0]) - 0.02;
            const maxX = Math.max(v.box[2], cap.box[2]) + 0.02;
            const gapRows: Placed[][] = [];
            for (const row of lineMap.values()) {
              const members = row.filter(
                (a) =>
                  !captionItemSet.has(a) &&
                  !chromeItems.has(a) &&
                  !a.rotated &&
                  (a.x + a.w / 2) / width >= minX &&
                  (a.x + a.w / 2) / width <= maxX &&
                  (a.y - a.h * 0.35) / height >= cap.box[3] - 0.002 &&
                  (a.y - a.h * 0.35) / height <= v.box[1] + 0.004,
              );
              if (members.length) gapRows.push(members);
            }
            const looksLikeNarrativeProse = gapRows.some((row) => {
              const key = `${row[0].col}:${row[0].line}`;
              const txt = row
                .map((a) => a.item.str)
                .join(" ")
                .trim();
              return (
                result.proseProtectedLines.has(key) &&
                /[.!?。]$/.test(txt) &&
                !/\([^)]*%\)/.test(txt)
              );
            });
            if (
              gapRows.length > 0 &&
              gapRows.length <= 4 &&
              !looksLikeNarrativeProse
            ) {
              const gapBox = itemsNormBox(gapRows, width, height);
              v.box[0] = Math.min(v.box[0], gapBox[0]);
              v.box[1] = Math.max(
                cap.box[3] + 0.002,
                Math.min(v.box[1], gapBox[1] - 0.003),
              );
              v.box[2] = Math.max(v.box[2], gapBox[2]);
              for (const row of gapRows) {
                for (const a of row) excludeForMarkdown.add(a.index);
              }
            }
          }
          v.box[1] = Math.max(v.box[1], cap.box[3] + 0.002);
        } else if (
          cap.box[3] >= v.box[3] - 0.03 &&
          cap.box[1] > v.box[1] + 0.02
        ) {
          v.box[3] = Math.min(v.box[3], cap.box[1] - 0.002);
        }
      }
      continue;
    }

    // Figure/chart caption: merge any figure boxes sitting directly above this caption.
    const aboveIndices: number[] = [];
    for (let i = 0; i < merged.length; i++) {
      const v = merged[i];
      if (v.kind !== "figure") continue;
      const hOverlap =
        Math.min(v.box[2], cap.box[2] + 0.04) -
        Math.max(v.box[0], cap.box[0] - 0.04);
      if (hOverlap <= 0) continue;
      if (
        v.box[3] <= cap.box[1] + 0.025 &&
        cap.box[1] - v.box[3] <= 0.11 &&
        !proseBetween(v.box, cap.box)
      ) {
        aboveIndices.push(i);
      }
    }
    if (aboveIndices.length > 0) {
      const primary = merged[aboveIndices[0]];
      for (const idx of aboveIndices.slice(1)) {
        const extra = merged[idx];
        primary.box = [
          Math.min(primary.box[0], extra.box[0]),
          Math.min(primary.box[1], extra.box[1]),
          Math.max(primary.box[2], extra.box[2]),
          Math.max(primary.box[3], extra.box[3]),
        ];
        primary.score = Math.max(primary.score, extra.score);
      }
      for (let k = aboveIndices.length - 1; k >= 1; k--) {
        merged.splice(aboveIndices[k], 1);
      }
      // Expand downwards to capture subfigure labels or diagram callout boxes
      // sitting between the visual top and the caption top (excluding prose & caption).
      const minX = Math.min(primary.box[0], cap.box[0]) - 0.015;
      const maxX = Math.max(primary.box[2], cap.box[2]) + 0.015;
      for (const g of graphicNormItems) {
        if (captionItemSet.has(g.a) || chromeItems.has(g.a)) continue;
        if (
          g.box[0] >= minX &&
          g.box[2] <= maxX &&
          g.box[1] >= primary.box[1] - 0.015 &&
          g.box[3] <= cap.box[1] - 0.002
        ) {
          primary.box[0] = Math.min(primary.box[0], g.box[0]);
          primary.box[2] = Math.max(primary.box[2], g.box[2]);
          primary.box[3] = Math.max(primary.box[3], g.box[3]);
        }
      }
      // Never clip caption text into the cropped image.
      if (
        primary.box[3] > cap.box[1] - 0.002 &&
        primary.box[1] < cap.box[1] - 0.025
      ) {
        primary.box[3] = cap.box[1] - 0.002;
      }
    }
  }

  // Complex display formulas (`label === 7`) and confirmed figure/table visuals.
  const visuals: ClassifiedVisual[] = merged
    .filter((v) => v.box[2] - v.box[0] >= 0.05 && v.box[3] - v.box[1] >= 0.025)
    .map((v) => ({
      kind: v.kind,
      col: columnOfBox(v.box, gutter, width),
      box: v.box,
      score: v.score,
    }));

  // Ensure text/axis labels strictly inside confirmed figure/table boxes do not leak
  // into body paragraphs when a lower-confidence chart/table box was kept by caption evidence.
  for (const vis of visuals) {
    for (const a of result.body) {
      if (excludeForMarkdown.has(a.index) || a.rotated) continue;
      const cx = (a.x + a.w / 2) / width;
      const cy = (a.y - a.h * 0.33) / height;
      if (
        !isPointInside(
          cx,
          cy,
          vis.box[0],
          vis.box[1],
          vis.box[2],
          vis.box[3],
          -0.001,
        )
      )
        continue;
      const key = `${a.col}:${a.line}`;
      if (
        result.proseProtectedLines.has(key) &&
        !(vis.kind === "table" && vis.score >= 0.55)
      ) {
        continue;
      }
      if (
        strongProseBox(cx, cy, vis.score) &&
        !(vis.kind === "table" && vis.score >= 0.6)
      )
        continue;
      excludeForMarkdown.add(a.index);
    }
  }

  // Merge vertically stacked overlapping/tight formula boxes (`label === 7`) before
  // extracting members, and absorb same-band overhanging math glyphs + equation tags `(N)`
  // (including PP-DocLayout-S `label === 19` formula_number regions) so formulas never
  // clip glyphs like `\mathcal{N}^+` or leak orphan `(4)` paragraphs!
  const formulaNumRegions = regions.filter(
    ([id, sc]) => id === 19 && sc >= 0.35,
  );
  const rawFormulaBoxes: { box: NormBox; score: number }[] = [];
  for (const [label, score, x0, y0, x1, y1] of regions) {
    if (label !== 7 || score < 0.48) continue;
    const box: NormBox = [
      Math.max(0, x0),
      Math.max(0, y0),
      Math.min(1, x1),
      Math.min(1, y1),
    ];
    const hPx = (box[3] - box[1]) * height;
    const hasSameBandTag = formulaNumRegions.some(
      ([, , , t, , b]) => Math.min(box[3], b) >= Math.max(box[1], t) - 0.015,
    );
    const minH = hasSameBandTag ? bodyH * 1.15 : bodyH * 1.55;
    if (hPx < minH || box[2] - box[0] < 0.07) continue;
    rawFormulaBoxes.push({ box, score });
  }
  rawFormulaBoxes.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  const mergedFormulas: { box: NormBox; score: number }[] = [];
  for (const f of rawFormulaBoxes) {
    const fCol = columnOfBox(f.box, gutter, width);
    const prev = mergedFormulas.find((m) => {
      const mCol = columnOfBox(m.box, gutter, width);
      if (mCol !== 0 && fCol !== 0 && mCol !== fCol) return false;
      const vGap = Math.max(m.box[1] - f.box[3], f.box[1] - m.box[3]);
      const hOverlap =
        Math.min(m.box[2], f.box[2]) - Math.max(m.box[0], f.box[0]);
      // Merge only when overlapping or directly adjacent on same vertical band (e.g. split pieces of one equation)
      return vGap <= 0.004 && hOverlap > -0.05 && !proseBetween(m.box, f.box);
    });
    if (prev) {
      prev.box = [
        Math.min(prev.box[0], f.box[0]),
        Math.min(prev.box[1], f.box[1]),
        Math.max(prev.box[2], f.box[2]),
        Math.max(prev.box[3], f.box[3]),
      ];
      prev.score = Math.max(prev.score, f.score);
    } else {
      mergedFormulas.push({ box: [...f.box] as NormBox, score: f.score });
    }
  }

  for (const { box, score } of mergedFormulas) {
    const fCol = columnOfBox(box, gutter, width);
    const colMinX = fCol === 2 && gutter ? gutter.split / width + 0.003 : 0.01;
    const colMaxX = fCol === 1 && gutter ? gutter.split / width - 0.003 : 0.99;

    const coreMembers = result.body.filter((a) => {
      if (excludeForMarkdown.has(a.index) || a.rotated) return false;
      const cx = (a.x + a.w / 2) / width;
      const cy = (a.y - a.h * 0.33) / height;
      return isPointInside(cx, cy, box[0], box[1], box[2], box[3], 0.006);
    });
    if (!coreMembers.length) continue;

    // Reject prose paragraphs misclassified as formulas
    const coreText = coreMembers
      .map((a) => a.item.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    const longWords = (coreText.match(/[A-Za-z]{4,}/g) || []).length;
    if (longWords > 10) continue;

    // Sweep same-column items on the exact horizontal band of this formula to
    // (1) capture right/left-aligned equation tags "(4)" / "(2.3)" and
    // (2) absorb overhanging left/right math glyphs so nothing is sliced or leaked.
    const bandTop = box[1] - 0.01;
    const bandBot = box[3] + 0.012;
    const allMembers = new Set<Placed>(coreMembers);
    const tagMembers = new Set<Placed>();
    let formulaTag: string | undefined;

    // Group same-band candidate lines in the same column to check tag strings cleanly
    const sameBandByLine = new Map<string, Placed[]>();
    for (const a of result.body) {
      if (excludeForMarkdown.has(a.index) || a.rotated) continue;
      const ax0 = a.x / width;
      const ax1 = (a.x + a.w) / width;
      const cx = (ax0 + ax1) / 2;
      const cy = (a.y - a.h * 0.33) / height;
      if (cx < colMinX || cx > colMaxX) continue;
      if (cy < bandTop || cy > bandBot) continue;
      const key = `${a.col}:${a.line}`;
      if (!sameBandByLine.has(key)) sameBandByLine.set(key, []);
      sameBandByLine.get(key)!.push(a);
    }

    for (const [key, bandItems] of sameBandByLine) {
      if (result.proseProtectedLines.has(key)) continue;
      const nonCore = bandItems.filter((a) => !allMembers.has(a));
      if (!nonCore.length) continue;

      // Check for equation number cluster inside `label === 19` or matching "(N)"
      const inTagRegion = nonCore.filter((a) => {
        const cx = (a.x + a.w / 2) / width;
        const cy = (a.y - a.h * 0.33) / height;
        return formulaNumRegions.some(([, , l, t, r, b]) =>
          isPointInside(cx, cy, l, t, r, b, 0.008),
        );
      });
      if (inTagRegion.length) {
        const tagText = inTagRegion
          .map((a) => a.item.str)
          .join("")
          .replace(/\s+/g, "")
          .trim();
        if (equationTagRe.test(tagText)) {
          formulaTag = formulaTag ?? tagText;
          for (const a of inTagRegion) tagMembers.add(a);
        }
      }

      // Check remaining contiguous right-hand / left-hand items on this same band
      const remaining = nonCore.filter((a) => !tagMembers.has(a));
      const remText = remaining
        .map((a) => a.item.str)
        .join("")
        .replace(/\s+/g, "")
        .trim();
      if (punctAndEqTagRe.test(remText)) {
        const tagOnly = remText.match(
          /\(\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)$/,
        )?.[0];
        if (tagOnly) formulaTag = formulaTag ?? tagOnly;
        for (const a of remaining) tagMembers.add(a);
        continue;
      }

      // Check if remaining items end with a right-aligned equation tag e.g. "∅) (7)" or ". (4)"
      const sortedRem = [...remaining].sort((a, b) => a.x - b.x);
      let tagTailStart = -1;
      for (let k = sortedRem.length - 1; k >= 0; k--) {
        const suffix = sortedRem
          .slice(k)
          .map((a) => a.item.str)
          .join("")
          .replace(/\s+/g, "")
          .trim();
        if (punctAndEqTagRe.test(suffix)) {
          const tagOnly = suffix.match(
            /\(\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)$/,
          )?.[0];
          if (tagOnly) formulaTag = formulaTag ?? tagOnly;
          tagTailStart = k;
          break;
        }
      }
      if (tagTailStart >= 0) {
        for (let k = tagTailStart; k < sortedRem.length; k++) {
          tagMembers.add(sortedRem[k]);
        }
      }
      const mathAdj =
        tagTailStart >= 0 ? sortedRem.slice(0, tagTailStart) : sortedRem;
      const lineWords = (
        mathAdj
          .map((a) => a.item.str)
          .join(" ")
          .match(/[A-Za-z]{4,}/g) || []
      ).length;
      if (lineWords <= 3) {
        for (const a of mathAdj) {
          const ax0 = a.x / width;
          const ax1 = (a.x + a.w) / width;
          const nearLeft = ax1 >= box[0] - 0.065 && ax0 <= box[0] + 0.015;
          const nearRight = ax0 <= box[2] + 0.065 && ax1 >= box[2] - 0.015;
          if (nearLeft || nearRight) {
            allMembers.add(a);
          }
        }
      }
    }

    // Recompute clean formula box from absorbed non-tag members with generous padding
    // so calligraphic/italic glyphs like `\mathcal{N}^+` are never clipped at edges.
    let fL = box[0];
    let fT = box[1];
    let fR = box[2];
    let fB = box[3];
    for (const a of allMembers) {
      fL = Math.min(fL, a.x / width);
      fR = Math.max(fR, (a.x + a.w) / width);
      fT = Math.min(fT, (a.y - a.h * 0.96) / height);
      fB = Math.max(fB, (a.y + a.h * 0.32) / height);
    }
    const expandedBox: NormBox = [
      Math.max(colMinX, fL - 0.012),
      Math.max(0.01, fT - 0.004),
      Math.min(colMaxX, fR + 0.012),
      Math.min(0.99, fB + 0.004),
    ];
    // Trim right edge slightly before the right-aligned equation tag if tag sits far right
    if (tagMembers.size) {
      const tagMinX = Math.min(...[...tagMembers].map((a) => a.x / width));
      if (tagMinX > fR + 0.018) {
        expandedBox[2] = Math.min(expandedBox[2], tagMinX - 0.006);
      }
    }

    const orderedFormulaMembers = [...allMembers].sort(
      (a, b) => a.index - b.index,
    );
    const rawText = orderedFormulaMembers
      .map((a) => a.item.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    for (const a of allMembers) excludeForMarkdown.add(a.index);
    for (const a of tagMembers) excludeForMarkdown.add(a.index);

    visuals.push({
      kind: "formula",
      col: fCol,
      box: expandedBox,
      score,
      altText: rawText,
      formulaTag,
    });
  }

  const finalBody = result.body.filter((a) => !excludeForMarkdown.has(a.index));
  assignPrefixes(finalBody);

  return {
    body: finalBody,
    captions,
    footnotes,
    visuals,
    bodyH,
    bodyFace,
    gutter,
  };
}
