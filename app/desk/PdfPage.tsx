"use client";
import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import type { PDFViewer } from "pdfjs-dist/types/web/pdf_viewer";
import { pageLayout, pdfLib } from "./data";
import { bodyOrder } from "./bodyLayout";
import { detectRegions, loadRegionIndex, type Region } from "./layoutRegions";
import { printedLines } from "./selectionGeometry";
import { enableSelection, type Excerpt } from "./selection";

export type ReaderNavigation = {
  go: (page: number) => void;
  zoom: (factor: number) => void;
};
type Props = {
  doc: PDFDocumentProxy;
  pdfUrl: string;
  start: number;
  smart: boolean;
  pan: boolean;
  navigation: RefObject<ReaderNavigation | null>;
  onSelection: (e: Excerpt) => void;
  onPage: (page: number) => void;
  onZoom: (zoom: number) => void;
  onLayout: (columns: boolean, text: boolean) => void;
};

export default function PdfPage(props: Props) {
  const hostRef = useRef<HTMLDivElement>(null),
    pagesRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const repaint = useRef<() => void>(() => {});
  const [error, setError] = useState("");
  useEffect(() => {
    const { doc, pdfUrl, navigation, start } = latest.current;
    const host = hostRef.current!,
      pages = pagesRef.current!;
    const ac = new AbortController(),
      options = { signal: ac.signal };
    let viewer: PDFViewer | undefined, observer: ResizeObserver | undefined;
    const removeSelection = enableSelection(host, (e) =>
      latest.current.onSelection(e),
    );
    const index = loadRegionIndex(pdfUrl);
    const cache = new Map<
      number,
      Promise<{
        layout: Awaited<ReturnType<typeof pageLayout>>;
        regions: Region[];
      }>
    >();
    const summary = new Map<number, [boolean, boolean]>();
    let fit = 1,
      factor = 1,
      initial = false,
      frame = 0,
      pinch = 0;
    const fail = (e: unknown) => {
      if (!ac.signal.aborted)
        setError(e instanceof Error ? e.message : String(e));
    };
    (async () => {
      // The viewer distribution reads the already initialized PDF.js API.
      const pdf = await pdfLib();
      const { PDFViewer, EventBus, PDFLinkService } =
        await import("pdfjs-dist/web/pdf_viewer.mjs");
      if (ac.signal.aborted) return;
      const bus = new EventBus(),
        links = new PDFLinkService({ eventBus: bus });
      const v = new PDFViewer({
        container: host,
        viewer: pages,
        eventBus: bus,
        linkService: links,
        textLayerMode: 0,
        annotationMode: 0,
        removePageBorders: true,
        enableDetailCanvas: false,
        maxCanvasPixels: 16000000,
      });
      viewer = v;
      links.setViewer(v);
      links.setDocument(doc);
      const first = await doc.getPage(1);
      if (ac.signal.aborted) return;
      const firstWidth = first.getViewport({ scale: 1 }).width;
      const fitWidth = () =>
        Math.max(0.15, (host.clientWidth - 12) / ((firstWidth * 96) / 72));
      function zoomTo(value: number, origin?: number[]) {
        factor = Math.max(0.35, Math.min(4, value));
        const scale = fit * factor;
        if (!origin) {
          const b = host.getBoundingClientRect();
          origin = [b.left + b.width / 2, b.top + b.height / 2];
        }
        v.updateScale({
          scaleFactor: scale / v.currentScale,
          origin,
          drawingDelay: 160,
        });
        latest.current.onZoom(factor);
      }
      const jobs = new WeakMap<HTMLElement, number>();
      async function layer(n: number) {
        const pv = v.getPageView(n - 1);
        const page = pv?.pdfPage,
          canvas = pv?.div.querySelector(
            ".canvasWrapper canvas",
          ) as HTMLCanvasElement | null;
        if (!page || !canvas || !pv.div.isConnected) return;
        const renderedScale = pv.scale;
        const expectedScale = Math.round(fit * factor * 100) / 100;
        const renderedZoom =
          Math.abs(renderedScale - expectedScale) <= 0.02
            ? Math.round(factor * 100)
            : Math.round((renderedScale / fit) * 100);
        const slot = pv.div as HTMLDivElement;
        const smart = latest.current.smart;
        const old = slot.querySelector<HTMLElement>(".paper-selection");
        if (
          old &&
          old.dataset.smart === String(smart) &&
          old.dataset.zoom === String(renderedZoom)
        )
          return;
        const job = (jobs.get(slot) ?? 0) + 1;
        jobs.set(slot, job);
        let data = cache.get(n);
        if (!data) {
          data = Promise.all([
            pageLayout(page),
            index.then((list) => list?.[n - 1] ?? detectRegions(canvas)),
          ]).then(([layout, regions]) => ({ layout, regions }));
          cache.set(n, data);
        }
        const { layout, regions } = await data;
        if (
          ac.signal.aborted ||
          jobs.get(slot) !== job ||
          !canvas.isConnected ||
          Math.abs(pv.scale - renderedScale) > 0.001
        )
          return;
        const base = page.getViewport({ scale: 1 });
        const order = smart
          ? bodyOrder(layout.order, regions, base.width, base.height)
          : [...layout.order].sort((a, b) => a.index - b.index);
        const el = document.createElement("div");
        el.className = "textLayer paper-selection";
        el.dataset.smart = String(smart);
        el.dataset.pdfWidth = String(base.width);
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
        const tl = new pdf.TextLayer({
          textContentSource: layout.content,
          container: el,
          viewport: pv.viewport,
        });
        await tl.render();
        if (
          ac.signal.aborted ||
          jobs.get(slot) !== job ||
          !canvas.isConnected ||
          Math.abs(pv.scale - renderedScale) > 0.001
        )
          return;
        const frag = document.createDocumentFragment();
        const equations = regions.filter(
          ([label, score]) => label === 7 && score >= 0.4,
        );
        let previous: (typeof order)[number] | undefined;
        const lines = printedLines(order, base.width, base.height);
        for (const a of order) {
          const span = tl.textDivs[a.index];
          span.dataset.col = String(a.col);
          // PDF.js registers its embedded faces with the document FontFaceSet.
          // Their Unicode cmap lets the browser wrap and select the actual text.
          const face = a.item.fontName;
          const family = layout.content.styles[face]?.fontFamily;
          const fallback =
            family === "monospace" || family === "sans-serif"
              ? family
              : "serif";
          const displayFace = layout.excerptFace(a.item);
          span.dataset.excerptFont = displayFace
            ? CSS.escape(displayFace) + ", " + fallback
            : fallback;
          span.dataset.excerptScale = String(a.h / bodySize);
          span.dataset.pdfLeft = String(a.x / base.width);
          span.dataset.pdfRight = String((a.x + a.w) / base.width);
          span.dataset.baseline = String(a.y / base.height);
          span.dataset.fontHeight = String(a.h / base.height);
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
          span.dataset.line = a.col + "-" + a.line;
          const line = lines.get(span.dataset.line)!;
          span.dataset.lineTop = String(line.top);
          span.dataset.lineBottom = String(line.bottom);
          span.dataset.lineRight = String(line.right);
          span.dataset.lineEdge = String(line.edge);
          if (parseFloat(span.style.getPropertyValue("--rotate")))
            span.dataset.rotated = "1";
          const x = (a.x + a.w / 2) / base.width,
            y = (a.y - a.h * 0.35) / base.height;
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
        el.replaceChildren(frag);
        old?.remove();
        slot.appendChild(el);
        // Match hit testing to the same PDF advances as the visible page.
        // PDF.js measures with its canvas font, browser fallback spans may be wider.
        const pageWidth = el.getBoundingClientRect().width;
        const scales = order.map((a) => {
          const span = tl.textDivs[a.index];
          if (span.dataset.rotated) return 0;
          const measured = span.getBoundingClientRect().width;
          const scale =
            parseFloat(span.style.getPropertyValue("--scale-x")) || 1;
          return measured > 0
            ? (scale * (a.w / base.width) * pageWidth) / measured
            : 0;
        });
        order.forEach((a, i) => {
          if (scales[i] > 0)
            tl.textDivs[a.index].style.setProperty(
              "--scale-x",
              String(scales[i]),
            );
        });
        el.dataset.zoom = String(renderedZoom);
        summary.set(n, [layout.columns, !!order.length]);
        if (v.currentPageNumber === n)
          latest.current.onLayout(layout.columns, !!order.length);
      }
      bus.on(
        "pagerendered",
        ({
          pageNumber,
          cssTransform,
        }: {
          pageNumber: number;
          cssTransform: boolean;
        }) => {
          if (!cssTransform) void layer(pageNumber).catch(fail);
        },
      );
      repaint.current = () => {
        for (const page of pages.querySelectorAll<HTMLElement>(
          ".page[data-loaded]",
        ))
          void layer(Number(page.dataset.pageNumber)).catch(fail);
      };
      bus.on("pagesinit", () => {
        fit = fitWidth();
        v.currentScale = fit;
        v.currentPageNumber = Math.min(doc.numPages, Math.max(1, start));
        initial = true;
        observer = new ResizeObserver(() => {
          if (!initial || ac.signal.aborted) return;
          const next = fitWidth();
          if (Math.abs(next - fit) > 0.001) {
            fit = next;
            zoomTo(factor);
          }
        });
        observer.observe(host);
      });
      bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
        latest.current.onPage(pageNumber);
        const state = summary.get(pageNumber);
        if (state) latest.current.onLayout(...state);
      });
      navigation.current = {
        go(n) {
          v.currentPageNumber = n;
        },
        zoom: zoomTo,
      };
      let pending = 1,
        ox = 0,
        oy = 0;
      function flush() {
        frame = 0;
        if (pending !== 1) {
          zoomTo(factor * pending, [ox, oy]);
          pending = 1;
        }
      }
      function queue(ratio: number, x: number, y: number) {
        pending *= ratio;
        ox = x;
        oy = y;
        if (!frame) frame = requestAnimationFrame(flush);
      }
      host.addEventListener(
        "wheel",
        (e) => {
          if (!e.ctrlKey || !initial) return;
          e.preventDefault();
          if (pinch) return;
          queue(
            Math.exp(
              -Math.max(
                -120,
                Math.min(120, e.deltaY * (e.deltaMode === 1 ? 16 : 1)),
              ) * 0.01,
            ),
            e.clientX,
            e.clientY,
          );
        },
        { ...options, passive: false },
      );
      type Gesture = Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      host.addEventListener(
        "gesturestart",
        (e) => {
          e.preventDefault();
          pinch = (e as Gesture).scale || 1;
        },
        { ...options, passive: false },
      );
      host.addEventListener(
        "gesturechange",
        (e) => {
          e.preventDefault();
          const g = e as Gesture;
          if (pinch && g.scale > 0) {
            queue(g.scale / pinch, g.clientX, g.clientY);
            pinch = g.scale;
          }
        },
        { ...options, passive: false },
      );
      host.addEventListener(
        "gestureend",
        (e) => {
          e.preventDefault();
          pinch = 0;
        },
        { ...options, passive: false },
      );
      v.setDocument(doc);
    })().catch(fail);
    return () => {
      ac.abort();
      removeSelection();
      observer?.disconnect();
      cancelAnimationFrame(frame);
      navigation.current = null;
      repaint.current = () => {};
      if (viewer) {
        viewer.setDocument(null!);
        viewer.cleanup();
      }
      pages.replaceChildren();
    };
  }, [props.doc, props.pdfUrl, props.navigation]);
  useEffect(() => {
    repaint.current();
  }, [props.smart]);
  const drag = useRef<{ x: number; y: number; l: number; t: number } | null>(
    null,
  );
  return (
    <div className="pdf-frame">
      <div
        ref={hostRef}
        className={"canvas-area continuous" + (props.pan ? " pan" : "")}
        tabIndex={0}
        onPointerDown={(e) => {
          if (!props.pan) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            l: e.currentTarget.scrollLeft,
            t: e.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d)
            e.currentTarget.scrollTo(
              d.l + d.x - e.clientX,
              d.t + d.y - e.clientY,
            );
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <div ref={pagesRef} className="pdfViewer" />
      </div>
      {error && <p className="pdf-error error">{error}</p>}
    </div>
  );
}
