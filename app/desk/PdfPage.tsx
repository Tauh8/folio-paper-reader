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
import { trackPagePosition } from "./pagePosition";
import { pdfLib } from "./pdfDocument";
import { createPageLayouts } from "./pageLayout";
import { createSelectionLayers, type PageStatus } from "./selectionLayer";
import { enableSelection, type Excerpt } from "./selection";

export type ReaderNavigation = {
  go: (page: number, fraction?: number) => void;
  zoom: (factor: number) => void;
};
type Props = {
  doc: PDFDocumentProxy;
  pid: string;
  pdfUrl: string;
  start: number;
  initialZoom?: number;
  smart: boolean;
  pan: boolean;
  navigation: RefObject<ReaderNavigation | null>;
  onSelection: (e: Excerpt) => void;
  onPendingPage?: (page: number) => void;
  onPage: (page: number) => void;
  onZoom: (zoom: number) => void;
  onLayout: (status: PageStatus | null) => void;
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
    const { doc, pid, pdfUrl, navigation, start } = latest.current;
    const host = hostRef.current!,
      pages = pagesRef.current!;
    const ac = new AbortController(),
      options = { signal: ac.signal };
    let viewer: PDFViewer | undefined, observer: ResizeObserver | undefined;
    let pendingPage = 0;
    const selection = enableSelection(
      host,
      (e) => latest.current.onSelection(e),
      (n) => {
        pendingPage = n;
        latest.current.onPendingPage?.(n);
        // The viewer normally renders just the visible pages. Request a
        // skipped page through its queue without scrolling the reader.
        const view = n && viewer?.getPageView(n - 1);
        if (!view || viewer?.renderingQueue?.isViewFinished(view)) return;
        void doc
          .getPage(n)
          .then((page) => {
            if (ac.signal.aborted || pendingPage !== n) return;
            if (!view.pdfPage) view.setPdfPage(page);
            viewer?.renderingQueue?.renderView(view);
          })
          .catch(fail);
      },
    );
    const layouts = createPageLayouts(doc, pid, pdfUrl, ac.signal);
    let fit = 1,
      factor = latest.current.initialZoom ?? 1,
      initial = false,
      refitFrame = 0,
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
      const viewerOptions = {
        abortSignal: ac.signal,
        container: host,
        viewer: pages,
        eventBus: bus,
        linkService: links,
        textLayerMode: 0,
        annotationMode: 0,
        removePageBorders: true,
        enableDetailCanvas: false,
        // Bound backing-store memory on long documents and high DPI displays.
        maxCanvasPixels: doc.numPages > 120 ? 8000000 : 16000000,
      };
      // PDF.js refreshes twice on a pinch. The delayed repaint can
      // remove a newly restored text layer without another zoom event.
      // Bookmark at the actual invalidation, including same-scale redraws.
      class ReaderViewer extends PDFViewer {
        override refresh(...args: Parameters<PDFViewer["refresh"]>) {
          selection.remember();
          super.refresh(...args);
        }
      }
      const v = new ReaderViewer(viewerOptions);
      viewer = v;
      links.setViewer(v);
      links.setDocument(doc);
      const first = await doc.getPage(1);
      if (ac.signal.aborted) return;
      const firstWidth = first.getViewport({ scale: 1 }).width;
      const fitWidth = () =>
        Math.max(0.15, (host.clientWidth - 12) / ((firstWidth * 96) / 72));
      function zoomTo(value: number, origin?: number[], refit = false) {
        factor = Math.max(0.35, Math.min(4, value));
        const scale = fit * factor;
        if (!origin) {
          const b = host.getBoundingClientRect();
          origin = [b.left + b.width / 2, b.top + b.height / 2];
        }
        position.beforeZoom(origin[1], refit);
        v.updateScale({
          scaleFactor: scale / v.currentScale,
          origin,
          drawingDelay: 160,
        });
        position.align();
        latest.current.onZoom(factor);
      }
      const layers = createSelectionLayers(
        pdf,
        layouts,
        ac.signal,
        selection.remember,
      );
      function pageReady(page: HTMLElement) {
        const view = v.getPageView(Number(page.dataset.pageNumber) - 1);
        // The same toolbar percentage can span several fit widths. An
        // unrelated page can also finish before either selection endpoint.
        return (
          view?.div === page &&
          view.scale === v.currentScale &&
          !!layers.status(view, latest.current.smart)
        );
      }
      const position = trackPagePosition(v, host, pageReady, (enabled) => {
        if (enabled) observer?.observe(pages);
        else observer?.unobserve(pages);
      });
      ac.signal.addEventListener("abort", position.cancel, { once: true });
      function report(n: number) {
        if (!ac.signal.aborted && v.currentPageNumber === n)
          latest.current.onLayout(
            layers.status(v.getPageView(n - 1), latest.current.smart),
          );
      }
      async function layer(n: number) {
        const pv = v.getPageView(n - 1);
        if (!pv || ac.signal.aborted) return;
        const renderedScale = pv.scale;
        const expectedScale = Math.round(fit * factor * 100) / 100;
        const renderedZoom =
          Math.abs(renderedScale - expectedScale) <= 0.02
            ? Math.round(factor * 100)
            : Math.round((renderedScale / fit) * 100);
        await layers.render(pv, latest.current.smart, renderedZoom);
        position.align();
        if (!ac.signal.aborted) selection.restore(pageReady);
        report(n);
      }
      bus.on("pagerendered", ({ pageNumber }: { pageNumber: number }) => {
        // At PDF.js's canvas size limit the final render is CSS-only.
        void layer(pageNumber).catch(fail);
      });
      repaint.current = () => {
        selection.forget();
        report(v.currentPageNumber);
        for (const page of pages.querySelectorAll<HTMLElement>(
          ".page[data-loaded]",
        ))
          void layer(Number(page.dataset.pageNumber)).catch(fail);
      };
      bus.on("pagesinit", () => {
        fit = fitWidth();
        v.currentScale = fit * factor;
        initial = true;
        observer = new ResizeObserver(() => {
          if (!initial || ac.signal.aborted) return;
          // An expanding note rail changes both the host and the observed
          // pages. Resizing the pages during delivery can drop the next
          // WebKit observation. Coalesce width changes before the next paint.
          if (Math.abs(fitWidth() - fit) <= 0.001) return position.align();
          if (!refitFrame)
            refitFrame = requestAnimationFrame(() => {
              refitFrame = 0;
              const next = fitWidth();
              if (Math.abs(next - fit) > 0.001) {
                fit = next;
                zoomTo(factor, position.resizeOrigin(), true);
              }
              position.align();
            });
        });
        observer.observe(host);
        position.go(Math.min(doc.numPages, Math.max(1, start)));
      });
      bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
        if (!position.accepts(pageNumber)) return;
        latest.current.onPage(pageNumber);
        report(pageNumber);
      });
      navigation.current = { go: position.go, zoom: zoomTo };
      const interrupt = { ...options, capture: true };
      host.addEventListener("pointerdown", position.cancel, interrupt);
      document.addEventListener("keydown", position.cancel, interrupt);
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
          if (!e.ctrlKey || !initial) return position.cancel();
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
          position.cancel();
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
      selection.dispose();
      observer?.disconnect();
      cancelAnimationFrame(refitFrame);
      cancelAnimationFrame(frame);
      navigation.current = null;
      repaint.current = () => {};
      if (viewer) {
        viewer.setDocument(null!);
        viewer.cleanup();
      }
      pages.replaceChildren();
    };
  }, [props.doc, props.pid, props.pdfUrl, props.navigation]);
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
