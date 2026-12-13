import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api";
import type { PDFPageView } from "pdfjs-dist/types/web/pdf_page_view";
import type { createPageLayouts, PageLayout } from "./pageLayout";
import { lineKey, printedLines, spanCarets } from "./selectionGeometry.ts";

export type PageStatus = {
  mode: "empty" | "details" | "original" | "columns" | "body";
  recognized: boolean;
};

type Pdf = Pick<typeof import("pdfjs-dist"), "TextLayer">;
type Layer = InstanceType<Pdf["TextLayer"]>;

export function createSelectionLayers(
  pdf: Pdf,
  read: ReturnType<typeof createPageLayouts>,
  signal: AbortSignal,
  beforeReplace: () => void,
) {
  const jobs = new WeakMap<HTMLElement, object>();
  // Key by the installed element so PDF.js can release offscreen pages.
  const mounted = new WeakMap<
    HTMLElement,
    { canvas: HTMLCanvasElement; scale: number; status: PageStatus }
  >();

  function status(view: PDFPageView | undefined, smart: boolean) {
    if (!view || signal.aborted) return null;
    const el = view.div.querySelector<HTMLElement>(".paper-selection");
    if (el?.dataset.smart !== String(smart)) return null;
    const installed = mounted.get(el);
    if (
      !installed ||
      installed.scale !== view.scale ||
      !installed.canvas.isConnected ||
      installed.canvas !== view.div.querySelector(".canvasWrapper canvas")
    )
      return null;
    return installed.status;
  }

  async function render(view: PDFPageView, smart: boolean, zoom: number) {
    const { div: slot, scale, viewport } = view;
    const page: PDFPageProxy | null = view.pdfPage;
    const canvas = slot.querySelector<HTMLCanvasElement>(
      ".canvasWrapper canvas",
    );
    // Even a switch back to the already visible mode invalidates the other job.
    const job = {};
    jobs.set(slot, job);
    if (!page || !canvas?.isConnected || signal.aborted) return;
    const old = slot.querySelector<HTMLElement>(".paper-selection");
    const previous = old && mounted.get(old);
    if (
      previous?.canvas === canvas &&
      previous.scale === scale &&
      old?.dataset.smart === String(smart) &&
      old.dataset.zoom === String(zoom)
    )
      return;
    const current = () =>
      !signal.aborted &&
      jobs.get(slot) === job &&
      canvas.isConnected &&
      slot.contains(canvas) &&
      view.scale === scale &&
      view.pdfPage === page;
    try {
      const layout = await read(page, canvas, smart);
      if (!current()) return;
      const el = document.createElement("div");
      el.className = "textLayer paper-selection";
      el.dataset.smart = String(smart);
      el.dataset.zoom = String(zoom);
      const layer = new pdf.TextLayer({
        textContentSource: layout.content,
        container: el,
        viewport,
      });
      await layer.render();
      if (!current()) return;
      // An in-flight canvas can finish twice at the same scale. Protect
      // the current range before swapping its nodes, but never transfer
      // a selection between optimized and raw reading order.
      if (old?.isConnected && old.dataset.smart === el.dataset.smart)
        beforeReplace();
      const status = mountLayer(slot, el, layer, layout, smart);
      mounted.set(el, { canvas, scale, status });
    } catch (error) {
      if (current()) throw error;
    }
  }
  return { render, status };
}

function mountLayer(
  slot: HTMLElement,
  el: HTMLElement,
  tl: Layer,
  layout: PageLayout,
  smart: boolean,
): PageStatus {
  const { width, height, regions } = layout;
  // PDF.js limits textDivs on extremely dense pages.
  const order = layout.order.filter((a) => tl.textDivs[a.index]);
  el.dataset.pdfWidth = String(width);
  if (layout.gutter) el.dataset.gutter = String(layout.gutter.split / width);
  const sizes = order
    .flatMap(
      (a) =>
        Array(Math.max(1, Math.ceil(a.item.str.length / 8))).fill(
          a.h,
        ) as number[],
    )
    .sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 10;
  el.dataset.bodySize = String(bodySize);
  const equations = regions.filter(
    ([label, score]) => label === 7 && score >= 0.4,
  );
  const details = layout.details?.filter((a) => tl.textDivs[a.index]) ?? [];
  function populate(container: HTMLElement, entries: PageLayout["order"]) {
    const frag = document.createDocumentFragment();
    let previous: (typeof entries)[number] | undefined;
    const lines = printedLines(entries, width, height);
    for (const a of entries) {
      const span = tl.textDivs[a.index];
      const carets = layout.carets?.get(a.item);
      if (carets && carets.length === (span.textContent?.length ?? 0) + 1)
        spanCarets.set(span, carets);
      span.dataset.sourceIndex = String(a.index);
      span.dataset.col = String(a.col);
      // PDF.js registers its embedded faces with the document FontFaceSet.
      // Their Unicode cmap lets the browser wrap and select the actual text.
      const face = a.item.fontName;
      const family = layout.content.styles[face]?.fontFamily;
      const fallback =
        family === "monospace" || family === "sans-serif" ? family : "serif";
      const displayFace = layout.excerptFace(a.item);
      span.dataset.excerptFont = displayFace
        ? CSS.escape(displayFace) + ", " + fallback
        : fallback;
      span.dataset.excerptScale = String(a.h / bodySize);
      span.dataset.pdfLeft = String(a.x / width);
      span.dataset.pdfRight = String((a.x + a.w) / width);
      span.dataset.baseline = String(a.y / height);
      span.dataset.fontHeight = String(a.h / height);
      if (
        previous &&
        previous.line === a.line &&
        previous.col === a.col &&
        a.h < previous.h * 0.88 &&
        a.x - previous.x - previous.w < previous.h * 0.35 &&
        Math.abs(a.y - previous.y) > previous.h * 0.08
      ) {
        span.dataset.script = a.y > previous.y ? "_" : "^";
      }
      span.dataset.line = lineKey(a);
      const line = lines.get(span.dataset.line)!;
      span.dataset.lineTop = String(line.top);
      span.dataset.lineBottom = String(line.bottom);
      span.dataset.lineRight = String(line.right);
      span.dataset.lineEdge = String(line.edge);
      if (parseFloat(span.style.getPropertyValue("--rotate")))
        span.dataset.rotated = "1";
      const x = (a.x + a.w / 2) / width,
        y = (a.y - a.h * 0.35) / height;
      const equation = equations.findIndex(
        ([, , l, t, r, b]) => x >= l && x <= r && y >= t && y <= b,
      );
      if (equation >= 0) span.dataset.equation = String(equation);
      span.dataset.prefix =
        !previous || a.line !== previous.line || a.col !== previous.col
          ? "\n"
          : a.prefix;
      frag.append(span);
      previous = a;
    }
    container.replaceChildren(frag);
  }
  populate(el, order);
  slot.querySelector(".paper-detail")?.remove();
  slot.querySelector(".paper-selection")?.remove();
  slot.appendChild(el);
  if (details.length) {
    const detail = el.cloneNode(false) as HTMLElement;
    detail.className = "textLayer paper-detail";
    populate(detail, details);
    slot.appendChild(detail);
  }
  // Match hit testing to the same PDF advances as the visible page.
  // PDF.js measures with its canvas font, browser fallback spans may be wider.
  const pageWidth = el.getBoundingClientRect().width;
  const spans = order.concat(details);
  const scales = spans.map((a) => {
    const span = tl.textDivs[a.index];
    if (span.dataset.rotated) return 0;
    const measured = span.getBoundingClientRect().width;
    const scale = parseFloat(span.style.getPropertyValue("--scale-x")) || 1;
    return measured > 0 ? (scale * (a.w / width) * pageWidth) / measured : 0;
  });
  spans.forEach((a, i) => {
    if (scales[i] > 0)
      tl.textDivs[a.index].style.setProperty("--scale-x", String(scales[i]));
  });

  let mode: PageStatus["mode"];
  if (!order.length) mode = details.length ? "details" : "empty";
  else if (!smart) mode = "original";
  else mode = order.some((a) => a.col === 2) ? "columns" : "body";
  return { mode, recognized: layout.recognized };
}
