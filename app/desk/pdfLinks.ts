import type {
  PDFDocumentProxy,
  PDFPageProxy,
} from "pdfjs-dist/types/src/display/api";
import { formatUrlHint, normalizeExternalUrl } from "./openExternal.ts";

export type PdfNamedAction =
  "NextPage" | "PrevPage" | "FirstPage" | "LastPage" | "GoBack" | "GoForward";

export type PdfLinkTarget =
  | { kind: "external"; url: string }
  | { kind: "internal"; page: number; y?: number }
  | { kind: "action"; action: PdfNamedAction };

export type PdfPageLink = {
  id: string;
  page: number;
  /** Normalized [left, top, right, bottom] in 0..1 page viewport coordinates */
  rect: [number, number, number, number];
  target: PdfLinkTarget;
  title?: string;
};

type RawLinkAnnotation = {
  id?: string;
  subtype?: string;
  url?: string;
  unsafeUrl?: string;
  dest?: unknown;
  action?: string;
  rect?: number[];
  quadPoints?: Float32Array | number[] | Array<{ x: number; y: number }>;
};

const NAMED_ACTIONS = new Set<PdfNamedAction>([
  "NextPage",
  "PrevPage",
  "FirstPage",
  "LastPage",
  "GoBack",
  "GoForward",
]);

const destCache = new WeakMap<
  PDFDocumentProxy,
  Map<string, { page: number; y?: number } | null>
>();
const pageLinkCache = new WeakMap<
  PDFDocumentProxy,
  Map<number, Promise<PdfPageLink[]>>
>();
const pageUnitHeightCache = new WeakMap<
  PDFDocumentProxy,
  Map<number, Promise<number>>
>();

function clamp01(n: number) {
  return Math.max(0, Math.min(1, n));
}

function getDestCache(doc: PDFDocumentProxy) {
  let map = destCache.get(doc);
  if (!map) {
    map = new Map();
    destCache.set(doc, map);
  }
  return map;
}

async function getPageUnitViewport(doc: PDFDocumentProxy, pageNumber: number) {
  let map = pageUnitHeightCache.get(doc);
  if (!map) {
    map = new Map();
    pageUnitHeightCache.set(doc, map);
  }
  let pending = map.get(pageNumber);
  if (!pending) {
    pending = doc
      .getPage(pageNumber)
      .then((p) => p.getViewport({ scale: 1 }).height || 1)
      .catch(() => 1);
    map.set(pageNumber, pending);
  }
  return pending;
}

/**
 * Resolve a PDF link destination (either a named destination string or an
 * explicit PDF destination array `[pageRef, { name: "XYZ" | "FitH" | ... }, ...]`)
 * into a 1-based page number and normalized top-down Y fraction `0..1`.
 */
export async function resolvePdfDest(
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<{ page: number; y?: number } | null> {
  if (!dest) return null;
  const cache = getDestCache(doc);
  const cacheKey = typeof dest === "string" ? `name:${dest}` : "";
  if (cacheKey && cache.has(cacheKey)) {
    return cache.get(cacheKey) ?? null;
  }

  let explicit: unknown = dest;
  if (typeof dest === "string") {
    try {
      explicit = await doc.getDestination(dest);
    } catch {
      explicit = null;
    }
  }
  if (!Array.isArray(explicit) || !explicit.length) {
    if (cacheKey) cache.set(cacheKey, null);
    return null;
  }

  const ref = explicit[0];
  let pageNumber = 0;
  try {
    if (typeof ref === "number" && Number.isFinite(ref)) {
      pageNumber = Math.floor(ref) + 1;
    } else if (ref && typeof ref === "object") {
      pageNumber =
        (await doc.getPageIndex(ref as { num: number; gen: number })) + 1;
    }
  } catch {
    pageNumber = 0;
  }
  if (pageNumber < 1 || pageNumber > doc.numPages) {
    if (cacheKey) cache.set(cacheKey, null);
    return null;
  }

  let y: number | undefined;
  const kind =
    explicit[1] && typeof explicit[1] === "object"
      ? String((explicit[1] as { name?: string }).name || "")
      : "";
  let pdfTop: number | null = null;
  if (kind === "XYZ" && typeof explicit[3] === "number") {
    pdfTop = explicit[3];
  } else if (
    (kind === "FitH" || kind === "FitBH") &&
    typeof explicit[2] === "number"
  ) {
    pdfTop = explicit[2];
  } else if (kind === "FitR" && typeof explicit[5] === "number") {
    pdfTop = explicit[5];
  }

  if (pdfTop !== null && Number.isFinite(pdfTop)) {
    try {
      const targetPage = await doc.getPage(pageNumber);
      const vp = targetPage.getViewport({ scale: 1 });
      const [, vy] = vp.convertToViewportPoint(0, pdfTop);
      const h = vp.height || (await getPageUnitViewport(doc, pageNumber));
      if (h > 0 && Number.isFinite(vy)) {
        // Leave a tiny breathing margin above the target baseline so the linked
        // heading, figure, or citation lands cleanly below the viewport top.
        y = clamp01((vy - 10) / h);
      }
    } catch {
      // Fall back to top of target page.
    }
  }

  const resolved = { page: pageNumber, y };
  if (cacheKey) cache.set(cacheKey, resolved);
  return resolved;
}

function annotationRectsToNormalized(
  ann: RawLinkAnnotation,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
): [number, number, number, number][] {
  const w = viewport.width || 1;
  const h = viewport.height || 1;
  const out: [number, number, number, number][] = [];

  const pushPdfRect = (r: [number, number, number, number]) => {
    const [vx1, vy1, vx2, vy2] = viewport.convertToViewportRectangle(r);
    const left = clamp01(Math.min(vx1, vx2) / w);
    const right = clamp01(Math.max(vx1, vx2) / w);
    const top = clamp01(Math.min(vy1, vy2) / h);
    const bottom = clamp01(Math.max(vy1, vy2) / h);
    if (right - left >= 0.002 && bottom - top >= 0.002) {
      out.push([left, top, right, bottom]);
    }
  };

  // Prefer quadPoints when present so multi-line wrapped hyperlinks produce
  // tight per-line hit boxes rather than one giant rectangle covering adjacent text.
  const qp = ann.quadPoints;
  if (qp && qp.length >= 4) {
    if (typeof qp[0] === "number") {
      const nums = qp as Float32Array | number[];
      for (let i = 0; i + 7 < nums.length; i += 8) {
        const xs = [nums[i], nums[i + 2], nums[i + 4], nums[i + 6]];
        const ys = [nums[i + 1], nums[i + 3], nums[i + 5], nums[i + 7]];
        pushPdfRect([
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ]);
      }
    } else {
      const pts = qp as Array<{ x: number; y: number }>;
      for (let i = 0; i + 3 < pts.length; i += 4) {
        const xs = [pts[i].x, pts[i + 1].x, pts[i + 2].x, pts[i + 3].x];
        const ys = [pts[i].y, pts[i + 1].y, pts[i + 2].y, pts[i + 3].y];
        pushPdfRect([
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ]);
      }
    }
  }

  if (!out.length && Array.isArray(ann.rect) && ann.rect.length === 4) {
    pushPdfRect([ann.rect[0], ann.rect[1], ann.rect[2], ann.rect[3]]);
  }
  return out;
}

/**
 * Extract and resolve all clickable Link annotations on `page`, cached per
 * `(doc, pageNumber)` so both the interactive PDF viewer and the Markdown
 * extractor share identical link geometry and resolved targets.
 */
export function extractPageLinks(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
): Promise<PdfPageLink[]> {
  let byPage = pageLinkCache.get(doc);
  if (!byPage) {
    byPage = new Map();
    pageLinkCache.set(doc, byPage);
  }
  const existing = byPage.get(page.pageNumber);
  if (existing) return existing;

  const task = (async (): Promise<PdfPageLink[]> => {
    let raw: RawLinkAnnotation[] = [];
    try {
      raw = (await page.getAnnotations({
        intent: "display",
      })) as RawLinkAnnotation[];
    } catch {
      return [];
    }
    if (!raw?.length) return [];

    const viewport = page.getViewport({ scale: 1 });
    const links: PdfPageLink[] = [];
    let seq = 0;

    for (const ann of raw) {
      if (ann.subtype !== "Link") continue;
      const rects = annotationRectsToNormalized(ann, viewport);
      if (!rects.length) continue;

      let target: PdfLinkTarget | null = null;
      let title: string | undefined;

      const externalUrl = normalizeExternalUrl(ann.url || ann.unsafeUrl || "");
      if (externalUrl) {
        target = { kind: "external", url: externalUrl };
        title = `打开链接 · ${formatUrlHint(externalUrl)}`;
      } else if (ann.dest) {
        const dest = await resolvePdfDest(doc, ann.dest);
        if (dest) {
          target = { kind: "internal", page: dest.page, y: dest.y };
          title = `跳转到第 ${dest.page} 页`;
        }
      } else if (
        ann.action &&
        NAMED_ACTIONS.has(ann.action as PdfNamedAction)
      ) {
        const action = ann.action as PdfNamedAction;
        target = { kind: "action", action };
        const labels: Record<PdfNamedAction, string> = {
          NextPage: "下一页",
          PrevPage: "上一页",
          FirstPage: "第一页",
          LastPage: "最后一页",
          GoBack: "返回上一处",
          GoForward: "前进到下一处",
        };
        title = labels[action];
      }

      if (!target) continue;
      const baseId = ann.id || `p${page.pageNumber}-l${seq}`;
      rects.forEach((rect, idx) => {
        links.push({
          id: rects.length > 1 ? `${baseId}-${idx}` : baseId,
          page: page.pageNumber,
          rect,
          target,
          title,
        });
      });
      seq++;
    }

    return links;
  })();

  byPage.set(page.pageNumber, task);
  return task;
}

/**
 * Mount interactive PDF hyperlink hit targets onto a rendered `.page` element.
 * Coexists seamlessly with Folio's precision text selection (`selection.ts`):
 * stationary clicks trigger the link, while pointer drags (>= 4px) start text
 * selection cleanly across the link text without hijacking the gesture.
 */
export function mountPdfLinkLayer(
  slot: HTMLElement,
  links: PdfPageLink[],
  onActivate: (link: PdfPageLink) => void,
) {
  const existing = slot.querySelector<HTMLElement>(":scope > .pdf-link-layer");
  if (!links.length) {
    existing?.remove();
    return;
  }

  const layer = document.createElement("div");
  layer.className = "pdf-link-layer";
  layer.setAttribute("aria-label", "PDF 超链接");

  const frag = document.createDocumentFragment();
  for (const link of links) {
    const [l, t, r, b] = link.rect;
    const a = document.createElement("a");
    a.className = `pdf-link-hit is-${link.target.kind}`;
    a.draggable = false;
    a.dataset.linkKind = link.target.kind;
    if (link.target.kind === "external") {
      a.href = link.target.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    } else if (link.target.kind === "internal") {
      a.href = `#page-${link.target.page}`;
      a.dataset.destPage = String(link.target.page);
      if (link.target.y !== undefined) {
        a.dataset.destY = link.target.y.toFixed(4);
      }
    } else {
      a.href = `#action-${link.target.action}`;
      a.dataset.action = link.target.action;
    }
    if (link.title) {
      a.title = link.title;
      a.setAttribute("aria-label", link.title);
    }
    a.style.left = (l * 100).toFixed(4) + "%";
    a.style.top = (t * 100).toFixed(4) + "%";
    a.style.width = ((r - l) * 100).toFixed(4) + "%";
    a.style.height = ((b - t) * 100).toFixed(4) + "%";

    let downX = 0;
    let downY = 0;
    let hasDown = false;
    a.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      downX = e.clientX;
      downY = e.clientY;
      hasDown = true;
    });
    a.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.detail > 1) return;
      const movedDist = hasDown
        ? Math.hypot(e.clientX - downX, e.clientY - downY)
        : 0;
      hasDown = false;
      if (movedDist >= 5) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
      if (slot.closest(".pan")) return;
      onActivate(link);
    });
    frag.appendChild(a);
  }
  layer.appendChild(frag);
  if (existing) existing.replaceWith(layer);
  else slot.appendChild(layer);
}

/**
 * Briefly display a subtle horizontal arrival indicator on a rendered PDF page
 * after an internal link jump so the user's eye lands immediately on the target.
 */
export function flashPdfJumpTarget(
  pagesRoot: HTMLElement,
  pageNumber: number,
  fraction?: number,
) {
  const pageEl = pagesRoot.querySelector<HTMLElement>(
    `.page[data-page-number="${pageNumber}"]`,
  );
  if (!pageEl) return;
  pageEl.querySelectorAll(".pdf-jump-flash").forEach((el) => el.remove());
  const band = document.createElement("div");
  band.className = "pdf-jump-flash";
  band.setAttribute("aria-hidden", "true");
  const topPct = Math.max(0, Math.min(94, (fraction ?? 0.04) * 100));
  band.style.top = topPct.toFixed(2) + "%";
  pageEl.appendChild(band);
  window.setTimeout(() => band.remove(), 1700);
}
