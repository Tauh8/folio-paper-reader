"use client";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { classifyPage, type NormBox } from "./bodyLayout";
import { detectRegions, loadRegionIndex, type Region } from "./layoutRegions";
import { pageLayout } from "./pageLayout";
import { extractPageLinks } from "./pdfLinks";
import { detectRunningEdges } from "./readingOrder";
import {
  buildPageBlocks,
  mergeDocumentPages,
  type ExtractionState,
  type MarkdownBlock,
} from "./pdfMarkdown";

export type CroppedVisual = {
  asset: string;
  width: number;
  height: number;
  blob: Blob;
  dataUrl?: string;
};

// Crop a normalized box from a high-DPI rendered page canvas, trimming excess
// uniform white border and adding crisp 8px breathing padding.
async function cropVisual(
  canvas: HTMLCanvasElement,
  box: NormBox,
): Promise<{ blob: Blob; width: number; height: number } | null> {
  const cw = canvas.width;
  const ch = canvas.height;
  if (!cw || !ch) return null;

  const padX = Math.max(4, Math.round(cw * 0.004));
  const padY = Math.max(4, Math.round(ch * 0.004));
  let x0 = Math.max(0, Math.floor(box[0] * cw) - padX);
  let y0 = Math.max(0, Math.floor(box[1] * ch) - padY);
  let x1 = Math.min(cw, Math.ceil(box[2] * cw) + padX);
  let y1 = Math.min(ch, Math.ceil(box[3] * ch) + padY);
  const rawW = x1 - x0;
  const rawH = y1 - y0;
  if (rawW < 16 || rawH < 12) return null;

  const srcCtx = canvas.getContext("2d", { willReadFrequently: true });
  if (!srcCtx) return null;

  // Trim uniform near-white border around the detected bounding box so figures look crisp.
  try {
    const img = srcCtx.getImageData(x0, y0, rawW, rawH).data;
    const isInk = (px: number, py: number) => {
      const idx = (py * rawW + px) * 4;
      const a = img[idx + 3];
      if (a < 16) return false;
      return img[idx] < 246 || img[idx + 1] < 246 || img[idx + 2] < 246;
    };
    let minX = rawW,
      minY = rawH,
      maxX = -1,
      maxY = -1;
    const step = rawW * rawH > 900_000 ? 2 : 1;
    for (let y = 0; y < rawH; y += step) {
      for (let x = 0; x < rawW; x += step) {
        if (isInk(x, y)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      const keepPad = 8;
      const origX0 = x0;
      const origY0 = y0;
      x0 = Math.max(0, origX0 + minX - keepPad);
      y0 = Math.max(0, origY0 + minY - keepPad);
      x1 = Math.min(cw, origX0 + maxX + keepPad + 1);
      y1 = Math.min(ch, origY0 + maxY + keepPad + 1);
    }
  } catch {
    // Fallback to untrimmed box if pixel read is restricted.
  }

  const outW = Math.max(1, x1 - x0);
  const outH = Math.max(1, y1 - y0);
  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(canvas, x0, y0, outW, outH, 0, 0, outW, outH);

  const blob = await new Promise<Blob | null>((resolve) =>
    out.toBlob(resolve, "image/png"),
  );
  out.width = 0;
  out.height = 0;
  if (!blob) return null;
  return { blob, width: outW, height: outH };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("read blob failed"));
    reader.readAsDataURL(blob);
  });
}

export type ExtractProgress = {
  parsedPages: number;
  totalPages: number;
  blocks: MarkdownBlock[];
};

export type ExtractOptions = {
  doc: PDFDocumentProxy;
  pid: string;
  pdfUrl: string;
  signal: AbortSignal;
  saveAsset?: (asset: string, blob: Blob) => Promise<string>;
  onPage: (progress: ExtractProgress) => void;
};

// Extracts structured Markdown blocks + cropped high-DPI figure/table/formula PNGs
// from every page of `doc`, reusing the exact same layout & reading-order logic
// as Folio's precision text selection (`pageLayout` + `detectRunningEdges` +
// `detectRegions` + `classifyPage`).
export async function extractPdfToMarkdown({
  doc,
  pid,
  pdfUrl,
  signal,
  saveAsset,
  onPage,
}: ExtractOptions): Promise<MarkdownBlock[]> {
  signal.throwIfAborted();
  const totalPages = doc.numPages;

  const [regionIndex, runningEdges] = await Promise.all([
    loadRegionIndex(pdfUrl, signal).catch(() => null),
    detectRunningEdges(doc, signal),
  ]);
  signal.throwIfAborted();

  const perPage: MarkdownBlock[][] = [];
  const state: ExtractionState = { inReferences: false };
  const renderCanvas = document.createElement("canvas");

  try {
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      signal.throwIfAborted();
      const page = await doc.getPage(pageNumber);
      signal.throwIfAborted();

      const unit = page.getViewport({ scale: 1 });
      const scale = Math.min(
        2.2,
        Math.max(1.5, 2100 / Math.max(unit.width, unit.height, 1)),
      );
      const viewport = page.getViewport({ scale });
      renderCanvas.width = Math.ceil(viewport.width);
      renderCanvas.height = Math.ceil(viewport.height);

      const renderTask = page.render({ canvas: renderCanvas, viewport });
      const cancelRender = () => renderTask.cancel();
      signal.addEventListener("abort", cancelRender, { once: true });
      try {
        await renderTask.promise;
      } finally {
        signal.removeEventListener("abort", cancelRender);
      }
      signal.throwIfAborted();

      const [layout, regions, pageLinks] = await Promise.all([
        pageLayout(page, { pid, signal, text: page.getTextContent() }),
        (async (): Promise<Region[]> => {
          const indexed = regionIndex?.[pageNumber - 1];
          if (indexed) return indexed;
          return detectRegions(renderCanvas, signal);
        })(),
        extractPageLinks(doc, page).catch(() => []),
      ]);
      signal.throwIfAborted();

      const classified = classifyPage(
        layout.order,
        regions,
        layout.width,
        layout.height,
        {
          pageNumber,
          runningEdges,
          gutter: layout.gutter,
          reorder: true,
          recognized: layout.recognized,
        },
      );

      const pageBlocks = buildPageBlocks(
        classified,
        regions,
        pageNumber,
        layout.width,
        layout.height,
        state,
        pageLinks,
      );

      // Crop & persist high-DPI PNG images for every figure/table/formula on this page.
      for (const block of pageBlocks) {
        if (!block.image) continue;
        signal.throwIfAborted();
        const cropped = await cropVisual(renderCanvas, block.image.box);
        if (!cropped) {
          block.image = undefined;
          continue;
        }
        block.image.width = cropped.width;
        block.image.height = cropped.height;
        if (saveAsset) {
          block.image.url = await saveAsset(block.image.asset, cropped.blob);
        } else {
          block.image.url = await blobToDataUrl(cropped.blob);
        }
      }

      // Drop visual blocks whose crop produced no image.
      const cleanPageBlocks = pageBlocks.filter(
        (b) =>
          (b.kind !== "figure" && b.kind !== "table" && b.kind !== "formula") ||
          !!b.image?.url,
      );
      perPage.push(cleanPageBlocks);

      const merged = mergeDocumentPages(perPage);
      onPage({
        parsedPages: pageNumber,
        totalPages,
        blocks: merged,
      });
    }
  } finally {
    renderCanvas.width = 0;
    renderCanvas.height = 0;
  }

  return mergeDocumentPages(perPage);
}
