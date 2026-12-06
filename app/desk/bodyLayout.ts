import type { Placed } from "./data";
import type { Region } from "./layoutRegions";

// Model caption boxes occasionally enclose the following paragraph. Bound them
// with the actual caption's baseline, font changes, and paragraph spacing.
export function bodyOrder(
  items: Placed[],
  regions: Region[],
  width: number,
  height: number,
) {
  const rejected = new Set<Placed>();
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
      if (a.col !== col) continue;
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
