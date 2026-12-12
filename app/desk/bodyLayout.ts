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
  /^(?:fig(?:ure)?\.?|table|图|表)\s*[\dIVX]+(?:[\s]*[.:：]|\s+[-–—])/i;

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
  const rejected = new Set<Placed>();
  const lineNumbers = marginLineNumbers(items, width);
  lineNumbers.forEach((a) => rejected.add(a));
  const hasHorizontalProse = items.some(
    (a) =>
      !a.rotated && a.item.str.trim().length >= 20 && /\p{L}/u.test(a.item.str),
  );

  // Always reject rotated vertical margin stamps (e.g. arXiv:2403.04871v1) and
  // rotated plot-axis labels inside or beside detected graphic/chart regions.
  for (const a of items) {
    if (a.rotatedMargin) {
      rejected.add(a);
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
      if (nearGraphic || isolatedLabel) rejected.add(a);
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
  for (const label of captionedFigures(lineMap, bodyH)) rejected.add(label);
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
        before.forEach((a) => rejected.add(a));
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
    if (label === 18 && score < 0.65) continue; // chart fires noisily on dense text/math
    if (graphic.has(label) && label !== 18 && score < 0.48) {
      // A table title aligned directly above the box provides independent
      // evidence when the grid itself is faint on a scanned page.
      const captionedTable =
        options?.recognized &&
        label === 8 &&
        score >= 0.4 &&
        regions.some(
          ([id, , left, , right, bottom]) =>
            id === 9 &&
            left < x1 &&
            right > x0 &&
            bottom <= y0 + 0.003 &&
            y0 - bottom < 0.025,
        );
      if (!captionedTable) continue;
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
        // (allow high-confidence tables >= 0.82 to still filter table content).
        const key = `${a.col}:${a.line}`;
        if (proseProtectedLines.has(key) && !(label === 8 && score >= 0.82)) {
          continue;
        }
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

      if (isRunningHeader || isRunningFooter) {
        line.forEach((a) => rejected.add(a));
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

      if (
        captionStart.test(s) &&
        !continuesParagraph(lines[i - 1], line, width, rejected)
      ) {
        captionFont = first.item.fontName;
        captionFaces = new Set(line.map((a) => a.item.fontName));
        captionHeight = first.h;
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
            before.forEach((a) => rejected.add(a));
          }
        }
      } else if (captionFont) {
        const withinCaption = regions.some(
          ([id, sc, l, t, r, b]) =>
            [6, 9, 17].includes(id) &&
            sc >= 0.4 &&
            first.x / width < r &&
            (first.x + first.w) / width >= l &&
            first.y / height >= t &&
            first.y / height <= b + 0.003,
        );
        const lineKey = `${col}:${first.line}`;
        const sameCaptionStyle =
          captionHeight < bodyH * 0.94 &&
          captionFaces.has(first.item.fontName) &&
          Math.abs(maxH - captionHeight) < captionHeight * 0.09;
        const backToBodyProse =
          proseProtectedLines.has(lineKey) &&
          maxH >= bodyH * 0.94 &&
          (!withinCaption || first.y - prevY > captionHeight * 1.28);
        if (
          backToBodyProse ||
          (!withinCaption && !sameCaptionStyle && previousEnded) ||
          (first.item.fontName !== captionFont &&
            !(withinCaption && captionFaces.has(first.item.fontName)) &&
            first.h >= captionHeight * 0.88) ||
          first.y - prevY > captionHeight * 1.46 ||
          first.h > captionHeight * 1.15
        )
          captionFont = "";
      }
      if (
        license ||
        metadata ||
        captionFont ||
        (/^\d{1,5}$/.test(s) && first.y > height * 0.92)
      )
        line.forEach((a) => rejected.add(a));
      previousEnded = /[.!?。][)"’”\]]*$/.test(s);
      prevY = first.y;
    }
  }

  // A page's source layout is cached and reused for zoom and mode changes.
  // Re-clustering rewrites line, column and prefix. Never write those back
  // into the partially filtered source rows.
  const kept = items.filter((a) => !rejected.has(a)).map((a) => ({ ...a }));

  // Re-run geometric reading-order pass on clean body items so that rejected
  // figure/table/chart labels can never leave behind a phantom premature column flush.
  if (options?.reorder && kept.length) {
    const reordered = orderNormalizedItems(
      kept,
      width,
      height,
      options.pageNumber ?? 2,
      options.gutter ?? regionGutter(regions, width),
    );
    return reordered.order;
  }

  assignPrefixes(kept);
  return kept;
}
