import type { Placed } from "./data";
import type { Region } from "./layoutRegions";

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

  // Optional clean gutter bounds for two-column papers whose right-column line numbers
  // sit between column 1 and column 2.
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

// Model caption boxes occasionally enclose the following paragraph. Bound them
// with the actual caption's baseline, font changes, and paragraph spacing.
export function bodyOrder(
  items: Placed[],
  regions: Region[],
  width: number,
  height: number,
) {
  const rejected = new Set<Placed>();
  const lineNumbers = marginLineNumbers(items, width);
  lineNumbers.forEach((a) => rejected.add(a));
  const graphic = new Set([1, 8, 18, 20, 21]);
  const margin = new Set([3, 12, 13, 15]);
  for (const [label, score, x0, y0, x1, y1] of regions) {
    if (!graphic.has(label) && !margin.has(label)) continue;
    if (margin.has(label) && score < 0.37) continue;
    // Display math can also be classified as an image. Prefer the formula box.
    const containedFormula = regions.some(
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
      const x = (a.x + a.w / 2) / width,
        y = (a.y - a.h * 0.33) / height;
      if (
        x >= x0 - 0.002 &&
        x <= x1 + 0.002 &&
        y >= y0 - 0.002 &&
        y <= y1 + 0.002
      )
        rejected.add(a);
    }
  }
  for (const col of [0, 1, 2]) {
    const rows = new Map<number, Placed[]>();
    for (const a of items) {
      if (a.col !== col || lineNumbers.has(a)) continue;
      if (!rows.has(a.line)) rows.set(a.line, []);
      rows.get(a.line)!.push(a);
    }
    const lines = Array.from(rows.values());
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
      const s = line
        .map((a) => a.item.str)
        .join(" ")
        .trim();
      if (
        /^(?:PVLDB|ACM) (?:Reference Format|Artifact Availability)\b/i.test(s)
      )
        metadata = true;
      else if (
        metadata &&
        (/^(?:[0-9]+(?:\.[0-9]+)*\s+)?(?:introduction|background|preliminaries|overview|related work)\b/i.test(
          s,
        ) ||
          /^\d+(?:\.\d+)*\s+[A-Z]/.test(s) ||
          /^abstract$/i.test(s))
      )
        metadata = false;
      if (license && (first.h > 8 || first.y - prevY > 2.2 * first.h))
        license = false;
      if (
        /^(?:this work is licensed|permission to make digital|©\s?\d{4})/i.test(
          s,
        ) &&
        first.y > height * 0.65
      )
        license = true;
      if (
        /^(?:fig(?:ure)?\.?|table|图|表)\s*[\dIVX]+(?:[\s]*[.:：]|\s+[-–—])/i.test(
          s,
        )
      ) {
        captionFont = first.item.fontName;
        // A caption title can start in bold on one line and end on the next.
        captionFaces = new Set(line.map((a) => a.item.fontName));
        captionHeight = first.h;
        // Include small legends just outside the graphic detector's box.
        const image = regions
          .filter(
            ([id, , l, , r, b]) =>
              graphic.has(id) &&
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
              before.some((a) => a.item.str.trim().length > 28)
            )
              break;
            before.forEach((a) => rejected.add(a));
          }
        }
      } else if (captionFont) {
        const withinCaption = regions.some(
          ([id, , l, t, r, b]) =>
            [6, 9, 17].includes(id) &&
            first.x / width < r &&
            (first.x + first.w) / width >= l &&
            first.y / height >= t &&
            first.y / height <= b + 0.003,
        );
        if (
          (!withinCaption && previousEnded) ||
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
  return items.filter((a) => !rejected.has(a));
}
