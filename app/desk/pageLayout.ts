import type {
  PDFDocumentProxy,
  PDFPageProxy,
  TextContent,
  TextItem,
} from "pdfjs-dist/types/src/display/api";
import { readSubsetText } from "./pdfText.ts";
import { overlapsText, visibleFormText } from "./formClips.ts";
import { glyphPositions } from "./glyphPositions.ts";
import { needsTextLayer, recognizeText } from "./ocrText.ts";
import {
  detectRunningEdges,
  orderNormalizedItems,
  placeTextItems,
  type Placed,
} from "./readingOrder.ts";
import { bodyOrder, detailOrder } from "./bodyLayout.ts";
import {
  detectRegions,
  loadRegionIndex,
  type Region,
} from "./layoutRegions.ts";

export async function pageLayout(
  page: PDFPageProxy,
  source?: { pid: string; signal: AbortSignal; text: Promise<TextContent> },
) {
  const embedded = await (source?.text ?? page.getTextContent());
  source?.signal.throwIfAborted();
  const recognized =
    source && needsTextLayer(embedded.items)
      ? await recognizeText(page, source.pid, source.signal).catch(() => null)
      : null;
  source?.signal.throwIfAborted();
  const content = recognized ?? { ...embedded, items: embedded.items.slice() };
  const suspect = (item: TextContent["items"][number]): item is TextItem =>
    "str" in item && /[!"#$%\uFFFF\uFFFD]/u.test(item.str);
  // A single shared operator list handles font repair, cropped figures and
  // exact caret positions. A malformed drawing cannot disable text selection.
  const drawing =
    !recognized &&
    typeof page.getOperatorList === "function" &&
    content.items.some((item) => "str" in item && item.str.trim())
      ? await Promise.all([import("pdfjs-dist"), page.getOperatorList()]).catch(
          () => null,
        )
      : null;
  source?.signal.throwIfAborted();
  const repaired = new Set<TextItem>();
  if (!recognized)
    for (const [index, item] of content.items.entries()) {
      if (!suspect(item) || !page.commonObjs.has(item.fontName)) continue;
      const font = page.commonObjs.get(item.fontName);
      const em = Math.hypot(item.transform[0], item.transform[1]);
      const text = readSubsetText(item.str, (1000 * item.width) / em, font);
      if (text !== item.str) {
        // Running header detection shares the original text, never the repair.
        const replacement = { ...item, str: text };
        repaired.add(replacement);
        content.items[index] = replacement;
      }
    }
  // Repaired letters need the alphabetic subset of the same typeface.
  const faces = new Map<string, string>();
  const faceName = (id: string) =>
    page.commonObjs.has(id)
      ? page.commonObjs.get(id).name?.replace(/^[A-Z]{6}\+/, "")
      : undefined;
  if (repaired.size) {
    for (const item of content.items) {
      if ("str" in item && /[a-z]{3}/i.test(item.str) && !repaired.has(item)) {
        const name = faceName(item.fontName);
        if (name) faces.set(name, item.fontName);
      }
    }
  }
  const v = page.getViewport({ scale: 1 });
  const entries = placeTextItems(content.items, v, content.styles);
  let visible = entries;
  let carets: Map<TextItem, Float32Array> | undefined;
  if (drawing) {
    const [lib, ops] = drawing;
    try {
      if (ops.fnArray.includes(lib.OPS.paintFormXObjectBegin))
        visible = visibleFormText(
          entries,
          v.transform,
          ops,
          lib,
          overlapsText(entries),
        );
      carets = glyphPositions(visible, ops, lib);
    } catch {
      // Unknown rendering operators must leave the ordinary text layer usable.
    }
  }
  const { order, gutter } = orderNormalizedItems(
    visible,
    v.width,
    v.height,
    page.pageNumber,
  );
  return {
    content,
    width: v.width,
    height: v.height,
    recognized: !!recognized,
    gutter,
    order,
    carets,
    excerptFace: (item: TextItem) =>
      repaired.has(item) ? faces.get(faceName(item.fontName)) : item.fontName,
  };
}

type PageEntry = {
  text: Promise<TextContent>;
  layout?: ReturnType<typeof pageLayout>;
  regions?: Promise<Region[]>;
  body?: Placed[];
  details?: Placed[];
  original?: Placed[];
};

// Keep recent pages and up to ten header samples in a single per-document LRU.
// Both modes share parsing, OCR and classification. Zoom only rebuilds the DOM.
const PAGE_LIMIT = 16;
export function createPageLayouts(
  doc: PDFDocumentProxy,
  pid: string,
  pdfUrl: string,
  signal: AbortSignal,
) {
  const pages = new Map<number, PageEntry>();
  function entry(page: PDFPageProxy) {
    signal.throwIfAborted();
    const n = page.pageNumber;
    let value = pages.get(n);
    if (value) pages.delete(n);
    else {
      const text = page.getTextContent();
      value = { text };
      text.catch(() => {
        if (pages.get(n)?.text === text) pages.delete(n);
      });
      if (pages.size >= PAGE_LIMIT) pages.delete(pages.keys().next().value!);
    }
    pages.set(n, value);
    return value;
  }
  const index = loadRegionIndex(pdfUrl, signal);
  let edges: ReturnType<typeof detectRunningEdges> | undefined;
  return async (
    page: PDFPageProxy,
    canvas: HTMLCanvasElement,
    smart: boolean,
  ) => {
    const n = page.pageNumber;
    const cached = entry(page);
    if (smart) edges ??= detectRunningEdges(doc, signal, (p) => entry(p).text);
    cached.layout ??= pageLayout(page, { pid, signal, text: cached.text });
    cached.regions ??= index.then((list) => {
      signal.throwIfAborted();
      return list?.[n - 1] ?? detectRegions(canvas, signal);
    });
    try {
      const [layout, regions, runningEdges] = await Promise.all([
        cached.layout,
        cached.regions,
        smart ? edges : null,
      ]);
      signal.throwIfAborted();
      const { width, height, recognized } = layout;
      const order = smart
        ? (cached.body ??= bodyOrder(layout.order, regions, width, height, {
            pageNumber: n,
            runningEdges,
            gutter: layout.gutter,
            reorder: true,
            recognized,
          }))
        : (cached.original ??= [...layout.order].sort(
            (a, b) => a.index - b.index,
          ));
      const details = smart
        ? (cached.details ??= detailOrder(layout.order, order))
        : [];
      return { ...layout, order, regions, details };
    } catch (error) {
      // A rejected read must not poison retries or evict a newer entry.
      if (pages.get(n) === cached) pages.delete(n);
      throw error;
    }
  };
}
export type PageLayout = Awaited<
  ReturnType<ReturnType<typeof createPageLayouts>>
>;
