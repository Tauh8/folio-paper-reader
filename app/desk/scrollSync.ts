export type ScrollKnot = {
  /** Continuous PDF page coordinate: 1.0 = top of page 1, 2.5 = midpoint of page 2 */
  pdfPos: number;
  /** Corresponding vertical scrollTop (px) in the Markdown container */
  y: number;
};

/**
 * Build a monotonically non-decreasing piecewise-linear anchor table pairing
 * PDF continuous page positions with Markdown container scroll offsets.
 */
export function buildScrollKnots(
  pageAnchors: { page: number; y: number }[],
  maxPdfPos: number,
  maxReflowScroll: number,
): ScrollKnot[] {
  const safeMaxScroll = Math.max(0, maxReflowScroll);
  const safeMaxPdfPos = Math.max(1.01, maxPdfPos);

  const byPage = new Map<number, number>();
  for (const a of pageAnchors) {
    if (!Number.isFinite(a.page) || a.page < 1) continue;
    if (!Number.isFinite(a.y)) continue;
    const clampedY = Math.max(0, Math.min(safeMaxScroll, a.y));
    const existing = byPage.get(a.page);
    if (existing === undefined || clampedY < existing) {
      byPage.set(a.page, clampedY);
    }
  }

  const knots: ScrollKnot[] = [{ pdfPos: 1, y: 0 }];
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  for (const p of pages) {
    if (p <= 1 || p >= safeMaxPdfPos - 0.001) continue;
    const prevY = knots[knots.length - 1].y;
    const y = Math.max(prevY, byPage.get(p)!);
    knots.push({ pdfPos: p, y });
  }
  const finalY = Math.max(knots[knots.length - 1].y, safeMaxScroll);
  knots.push({ pdfPos: safeMaxPdfPos, y: finalY });
  return knots;
}

/**
 * Map a continuous PDF scroll position (`page + fraction`, starting at 1.0)
 * to a proportional scrollTop in the Markdown pane.
 */
export function pdfPosToReflowTop(knots: ScrollKnot[], pdfPos: number): number {
  if (!knots.length) return 0;
  if (knots.length === 1 || pdfPos <= knots[0].pdfPos) return knots[0].y;
  const last = knots[knots.length - 1];
  if (pdfPos >= last.pdfPos) return last.y;

  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i];
    const b = knots[i + 1];
    if (pdfPos >= a.pdfPos && pdfPos <= b.pdfPos) {
      const span = Math.max(1e-6, b.pdfPos - a.pdfPos);
      const t = (pdfPos - a.pdfPos) / span;
      return a.y + t * (b.y - a.y);
    }
  }
  return last.y;
}

/**
 * Inverse mapping: given a Markdown pane `scrollTop`, compute the proportional
 * continuous PDF page position (`page` + `fraction`).
 */
export function reflowTopToPdfPos(
  knots: ScrollKnot[],
  scrollTop: number,
): { page: number; fraction: number; pdfPos: number } {
  if (!knots.length) return { page: 1, fraction: 0, pdfPos: 1 };
  if (knots.length === 1 || scrollTop <= knots[0].y) {
    return { page: 1, fraction: 0, pdfPos: knots[0].pdfPos };
  }
  const last = knots[knots.length - 1];
  if (scrollTop >= last.y) {
    const p = Math.max(1, Math.floor(last.pdfPos));
    return {
      page: p,
      fraction: Math.max(0, Math.min(1, last.pdfPos - p)),
      pdfPos: last.pdfPos,
    };
  }

  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i];
    const b = knots[i + 1];
    if (scrollTop >= a.y && scrollTop <= b.y) {
      const spanY = b.y - a.y;
      const t = spanY > 1e-6 ? (scrollTop - a.y) / spanY : 0;
      const pdfPos = a.pdfPos + t * (b.pdfPos - a.pdfPos);
      const page = Math.max(1, Math.floor(pdfPos));
      return {
        page,
        fraction: Math.max(0, Math.min(1, pdfPos - page)),
        pdfPos,
      };
    }
  }

  const p = Math.max(1, Math.floor(last.pdfPos));
  return {
    page: p,
    fraction: Math.max(0, Math.min(1, last.pdfPos - p)),
    pdfPos: last.pdfPos,
  };
}
