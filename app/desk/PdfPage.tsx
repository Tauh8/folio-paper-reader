"use client";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { cleanText, pageLayout, pdfLib } from "./data";
export default function PdfPage({
  doc,
  page,
  width,
  smart,
  onSelection,
  onLayout,
}: {
  doc: PDFDocumentProxy;
  page: number;
  width: number;
  smart: boolean;
  onSelection: (s: string) => void;
  onLayout: (columns: boolean, text: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    startCol = useRef("0"),
    callback = useRef(onSelection),
    layout = useRef(onLayout),
    [error, setError] = useState("");
  callback.current = onSelection;
  layout.current = onLayout;
  useEffect(() => {
    const root = host.current!;
    let stale = false;
    let renderTask: { cancel: () => void } | undefined,
      textTask: { cancel: () => void } | undefined;
    setError("");
    root.replaceChildren();
    (async () => {
      const lib = await pdfLib(),
        p = await doc.getPage(page);
      if (stale) return;
      const v0 = p.getViewport({ scale: 1 }),
        v = p.getViewport({ scale: width / v0.width }),
        dpr = Math.min(
          2,
          window.devicePixelRatio || 1,
          Math.sqrt(12e6 / (v.width * v.height)),
        );
      root.style.width = v.width + "px";
      root.style.height = v.height + "px";
      root.style.setProperty("--total-scale-factor", String(v.scale));
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(v.width * dpr);
      canvas.height = Math.ceil(v.height * dpr);
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.setAttribute("aria-hidden", "true");
      const layer = document.createElement("div");
      layer.className = "textLayer";
      root.replaceChildren(canvas, layer);
      const render = p.render({
        canvas,
        viewport: v,
        transform: [dpr, 0, 0, dpr, 0, 0],
      });
      renderTask = render;
      const paint = render.promise.catch((e) => {
        if (!stale) throw e;
      });
      await Promise.all([
        paint,
        (async () => {
          const { content, order, columns } = await pageLayout(p, smart);
          if (stale) return;
          const t = new lib.TextLayer({
            textContentSource: content,
            container: layer,
            viewport: v,
          });
          textTask = t;
          await t.render();
          if (stale) return;
          const ordered = smart
            ? order
            : [...order].sort((a, b) => a.index - b.index);
          const frag = document.createDocumentFragment();
          for (const a of ordered) {
            const el = t.textDivs[a.index];
            el.dataset.col = String(a.col);
            el.dataset.prefix = a.prefix;
            frag.append(el);
          }
          layer.replaceChildren(frag);
          layout.current(columns, !!order.length);
        })(),
      ]);
    })().catch((e) => {
      if (!stale) setError("此页未能渲染：" + (e.message || "请重新打开文献"));
    });
    return () => {
      stale = true;
      renderTask?.cancel();
      textTask?.cancel();
      root.replaceChildren();
    };
  }, [doc, page, width, smart]);
  function selection(point?: { x: number; y: number }) {
    const root = host.current,
      sel = window.getSelection();
    if (!root || !sel?.rangeCount || sel.isCollapsed) return;
    const origin = startCol.current;
    if (
      point &&
      smart &&
      origin !== "0" &&
      sel.anchorNode &&
      root.contains(sel.anchorNode)
    ) {
      const end =
        sel.focusNode?.parentElement?.closest<HTMLElement>("[data-col]");
      if (!end || end.dataset.col !== origin) {
        const candidates = [
          ...root.querySelectorAll<HTMLElement>(
            '.textLayer span[data-col="' + origin + '"]',
          ),
        ];
        let nearest: HTMLElement | undefined,
          score = Infinity;
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          const dy = Math.max(r.top - point.y, point.y - r.bottom, 0),
            dx = Math.max(r.left - point.x, point.x - r.right, 0);
          const d = dy * 100000 + dx;
          if (d < score) {
            score = d;
            nearest = el;
          }
        }
        if (nearest?.firstChild) {
          const box = nearest.getBoundingClientRect();
          const offset =
            point.x > (box.left + box.right) / 2
              ? (nearest.textContent || "").length
              : 0;
          sel.setBaseAndExtent(
            sel.anchorNode,
            sel.anchorOffset,
            nearest.firstChild,
            offset,
          );
        }
      }
    }
    const range = sel.getRangeAt(0);
    if (
      !root.contains(range.startContainer) ||
      !root.contains(range.endContainer)
    )
      return;
    const col = startCol.current;
    let text = "";
    for (const el of root.querySelectorAll<HTMLElement>(
      ".textLayer span[data-col]",
    )) {
      if (
        !range.intersectsNode(el) ||
        (smart && col !== "0" && el.dataset.col !== col)
      )
        continue;
      const n = el.firstChild;
      if (!n) continue;
      let val = n.textContent || "";
      const from = range.startContainer === n ? range.startOffset : 0,
        to = range.endContainer === n ? range.endOffset : val.length;
      val = val.slice(from, to);
      if (val) text += (text ? el.dataset.prefix || "" : "") + val;
    }
    const result = cleanText(text);
    if (result) callback.current(result);
  }
  return (
    <div>
      {error && <p className="error">{error}</p>}
      <div
        className="pdf-sheet"
        ref={host}
        aria-label={"PDF 第 " + page + " 页"}
        onPointerDown={(e) => {
          startCol.current =
            (e.target as HTMLElement).closest<HTMLElement>("[data-col]")
              ?.dataset.col || "0";
        }}
        onPointerUp={(e) => {
          const point = { x: e.clientX, y: e.clientY };
          setTimeout(() => selection(point), 10);
        }}
        onKeyUp={() => setTimeout(selection, 10)}
        onTouchEnd={() => setTimeout(selection, 180)}
        onDoubleClick={() => setTimeout(selection, 10)}
      />
    </div>
  );
}
