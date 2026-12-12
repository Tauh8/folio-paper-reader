import type { PDFViewer } from "pdfjs-dist/types/web/pdf_viewer";

type Viewer = Pick<
  PDFViewer,
  "pagesCount" | "getPageView" | "currentPageNumber" | "update"
>;

// WebKit can scroll before preceding pages have their fitted heights.
// Keep the intended point on the page in view until its text layer is
// ready. Otherwise PDF.js can stop rendering the page we just navigated to.
export function trackPagePosition(
  viewer: Viewer,
  host: HTMLElement,
  ready: (page: HTMLElement) => boolean,
  watch: (enabled: boolean) => void,
) {
  let target:
    | { number: number; fraction: number; offset: number; jump: boolean }
    | undefined;
  const pageAt = (n: number) => viewer.getPageView(n - 1)?.div;
  const top = () => host.getBoundingClientRect().top + host.clientTop;
  function cancel() {
    if (!target) return;
    target = undefined;
    watch(false);
  }
  function align() {
    if (!target || !host.clientHeight) return;
    const page = pageAt(target.number);
    if (!page?.isConnected) return;
    const box = page.getBoundingClientRect();
    const delta =
      box.top + box.height * target.fraction - top() - target.offset;
    if (Math.abs(delta) > 1) {
      const before = host.scrollTop;
      host.scrollTop += delta;
      if (host.scrollTop !== before) viewer.update();
    }
    if (ready(page)) cancel();
  }
  function go(number: number) {
    if (!Number.isInteger(number) || number < 1 || number > viewer.pagesCount)
      return;
    // Nothing above the first page can change its position.
    if (number === 1) {
      cancel();
      viewer.currentPageNumber = 1;
      return;
    }
    target = { number, fraction: 0, offset: 0, jump: true };
    watch(true);
    viewer.currentPageNumber = number;
    align();
  }
  function beforeZoom(y: number) {
    if (!viewer.pagesCount || !host.clientHeight) return;
    align();
    if (target?.jump) return;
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
    const fraction = Math.max(0, Math.min(1, (y - box.top) / box.height));
    const offset = box.top + box.height * fraction - top();
    target = { number: lo, fraction, offset, jump: false };
    watch(true);
  }
  return {
    go,
    beforeZoom,
    align,
    cancel,
    accepts: (n: number) => !target?.jump || target.number === n,
  };
}
