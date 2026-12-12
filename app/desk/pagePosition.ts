import type { PDFViewer } from "pdfjs-dist/types/web/pdf_viewer";

type Viewer = Pick<
  PDFViewer,
  "pagesCount" | "getPageView" | "currentPageNumber" | "update"
>;
type Point = {
  number: number;
  fraction: number;
  offset: number;
  jump: boolean;
  refit: boolean;
};

// WebKit can scroll before preceding pages have their fitted heights.
// Keep the intended point in view until both the text and page size are
// ready. Otherwise PDF.js can stop rendering the page we just navigated to.
export function trackPagePosition(
  viewer: Viewer,
  host: HTMLElement,
  ready: (page: HTMLElement) => boolean,
  watch: (enabled: boolean) => void,
) {
  let target: Point | undefined;
  let lastZoom: Point | undefined;
  const win = host.ownerDocument.defaultView!;
  let confirmation: number | undefined;
  const pageAt = (n: number) => viewer.getPageView(n - 1)?.div;
  const top = () => host.getBoundingClientRect().top + host.clientTop;
  const readingInset = () => Math.min(72, host.clientHeight * 0.12);
  // Widening the page about the viewport center can push the first line of
  // a quote under the toolbar. Keep the visible selection, or the same line
  // used by "return to excerpt", steady while changing the surrounding UI.
  function resizeOrigin() {
    const box = host.getBoundingClientRect();
    const y = box.top + host.clientTop;
    const line = host
      .querySelector(".selection-bands rect")
      ?.getBoundingClientRect();
    const keep = line && line.top >= y && line.bottom <= y + host.clientHeight;
    return [box.left + box.width / 2, keep ? line.top : y + readingInset()];
  }
  function clearConfirmation() {
    if (confirmation === undefined) return;
    win.cancelAnimationFrame(confirmation);
    confirmation = undefined;
  }
  function cancel() {
    clearConfirmation();
    lastZoom = undefined;
    if (!target) return;
    target = undefined;
    watch(false);
  }
  function align(confirming = false) {
    if (!target || !host.clientHeight) return;
    const view = viewer.getPageView(target.number - 1);
    const page = view?.div;
    if (!page?.isConnected) return;
    const box = page.getBoundingClientRect();
    const delta =
      box.top + box.height * target.fraction - top() - target.offset;
    if (Math.abs(delta) > 0.5) {
      const before = host.scrollTop;
      host.scrollTop = Math.round(before + delta);
      if (host.scrollTop !== before) viewer.update();
    }
    if (!ready(page)) return;
    // WebKit can install the new text layer while the page still has its
    // pre-resize height. Keep observing until CSS has applied PDF.js's
    // viewport, allowing for its device-dependent rounding to canvas pixels.
    const step =
      parseFloat(page.style.getPropertyValue("--scale-round-y")) || 1;
    if (Math.abs(box.height - view.viewport.height) > step) return;
    // WebKit can restore the old scroll offset as the resized canvas is
    // composited. Confirm once on the following frame. A user gesture or
    // another navigation cancels this correction immediately.
    if (target.refit && !confirming) {
      confirmation ??= win.requestAnimationFrame(() => {
        confirmation = undefined;
        align(true);
      });
      return;
    }
    target = undefined;
    watch(false);
  }
  function go(number: number, fraction = 0) {
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return;
    if (!Number.isInteger(number) || number < 1 || number > viewer.pagesCount)
      return;
    // Nothing above the first page can change its position.
    if (number === 1 && !fraction) {
      cancel();
      viewer.currentPageNumber = 1;
      return;
    }
    clearConfirmation();
    lastZoom = undefined;
    // A quote can begin at the foot of a page. Keep some context above
    // its first line even if the paper is still being fitted to the view.
    const offset = fraction ? readingInset() : 0;
    target = { number, fraction, offset, jump: true, refit: false };
    watch(true);
    viewer.currentPageNumber = number;
    align();
  }
  function beforeZoom(y: number, refit = false) {
    if (!viewer.pagesCount || !host.clientHeight) return;
    align();
    if (target?.jump) {
      target.refit ||= refit;
      return;
    }
    // Find the page under the zoom origin even when a scroll event is
    // still pending. A gap stays the same distance from the next page.
    let lo = 1,
      hi = viewer.pagesCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const box = pageAt(mid)?.getBoundingClientRect();
      if (!box) return;
      if (box.bottom < y) lo = mid + 1;
      else hi = mid;
    }
    const box = pageAt(lo)?.getBoundingClientRect();
    if (!box?.height) return;
    const pageTop = box.top - top();
    const local = Math.max(0, Math.min(box.height, y - box.top));
    const offset = pageTop + local;
    let fraction = local / box.height;
    // WebKit rounds scrollTop to whole pixels. Reusing those rounded
    // coordinates on every pinch frame can move the text by entire lines.
    // Retain the exact point only while it still matches the displayed page.
    if (lastZoom?.number === lo) {
      const previous = pageTop + box.height * lastZoom.fraction;
      if (Math.abs(previous - lastZoom.offset) <= 0.5) {
        const movement = (offset - lastZoom.offset) / box.height;
        fraction = Math.max(0, Math.min(1, lastZoom.fraction + movement));
      }
    }
    clearConfirmation();
    target = { number: lo, fraction, offset, jump: false, refit };
    lastZoom = target;
    watch(true);
  }
  return {
    go,
    resizeOrigin,
    beforeZoom,
    align,
    cancel,
    accepts: (n: number) => !target?.jump || target.number === n,
  };
}
