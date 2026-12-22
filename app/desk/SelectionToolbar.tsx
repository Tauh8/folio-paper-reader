import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  Copy,
  Highlighter,
  Underline,
  Strikethrough,
  Languages,
  MessageSquarePlus,
  MessagesSquare,
  ChevronDown,
  Check,
} from "lucide-react";
import type { Excerpt } from "./selection";
import type { TextStyle } from "./marks";
import { palette } from "./PaperMarks";

export default function SelectionToolbar({
  selection,
  backwards,
  auto,
  showTranslate = true,
  toggle,
  dismiss,
  copy,
  markup,
  note,
  translate,
  ask,
}: {
  selection: Excerpt;
  backwards: boolean;
  auto: boolean;
  showTranslate?: boolean;
  toggle: () => void;
  dismiss: () => void;
  copy: () => void;
  markup: (kind: TextStyle, color?: string) => void;
  note: () => void;
  translate: () => void;
  ask: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [colors, setColors] = useState(false);
  const close = useEffectEvent(dismiss);
  useLayoutEffect(() => {
    const el = bar.current!;
    const host = el
      .closest(".document")
      ?.querySelector<HTMLElement>(".continuous");
    if (!host) return;
    const anchors = selection.anchors;
    const first = anchors[0],
      last = anchors.at(-1);
    const anchor = backwards ? first : last;
    if (!anchor) return;
    const pageFor = (n: number) =>
      host.querySelector<HTMLElement>('.page[data-page-number="' + n + '"]');
    function align() {
      if (!host || !anchor) return;
      const paper = pageFor(anchor.page)?.getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      if (!paper) return;
      const [l, t, r, b] = anchor.rect;
      const x = paper.left + paper.width * (backwards ? l : r);
      const top = paper.top + paper.height * t,
        bottom = paper.top + paper.height * b;
      el.style.visibility =
        bottom < bounds.top ||
        top > bounds.bottom ||
        x < bounds.left - 2 ||
        x > bounds.right + 2
          ? "hidden"
          : "visible";
      el.style.maxWidth = Math.max(0, bounds.width - 16) + "px";
      const w = el.offsetWidth,
        h = el.offsetHeight;
      const left = Math.max(
        bounds.left + 8,
        Math.min(x - w / 2, bounds.right - w - 8),
      );
      const above = top - h - 9;
      const below = bottom + 9;
      const useAbove =
        (backwards || below + h > bounds.bottom - 5) && above >= bounds.top + 5;
      const y = useAbove
        ? above
        : Math.max(bounds.top + 5, Math.min(below, bounds.bottom - h - 5));
      const origin = el.offsetParent?.getBoundingClientRect();
      if (!origin) return;
      el.style.left = left - origin.left + "px";
      el.style.top = y - origin.top + "px";
      el.dataset.up = String(y + 110 > bounds.bottom);
    }
    function outside(e: Event) {
      if (!el.contains(e.target as Node)) close();
    }
    function keys(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      if (e.altKey && e.key === "F10") {
        e.preventDefault();
        el.querySelector("button")?.focus({ preventScroll: true });
      }
    }
    const observer = new ResizeObserver(align);
    observer.observe(host);
    observer.observe(el);
    const page = pageFor(anchor.page);
    if (page) observer.observe(page);
    observer.observe(host.querySelector(".pdfViewer")!);
    host.addEventListener("scroll", align, { passive: true });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keys);
    align();
    return () => {
      observer.disconnect();
      host.removeEventListener("scroll", align);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keys);
    };
  }, [selection, backwards]);
  function run(action: () => void) {
    action();
    dismiss();
  }
  return (
    <div
      className="selection-toolbar"
      ref={bar}
      role="toolbar"
      aria-label="选段操作"
      aria-keyshortcuts="Alt+F10"
      onPointerDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        const items = Array.from(e.currentTarget.querySelectorAll("button"));
        const i = items.indexOf(e.target as HTMLButtonElement);
        e.preventDefault();
        items[
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : (i + (e.key === "ArrowLeft" ? -1 : 1) + items.length) %
                items.length
        ]?.focus();
      }}
    >
      <button title="复制" aria-label="复制选段" onClick={() => run(copy)}>
        <Copy />
        <span>复制</span>
      </button>
      <i />
      <button
        aria-label="高亮"
        title="高亮"
        onClick={() => run(() => markup("highlight"))}
      >
        <Highlighter />
        <span>高亮</span>
      </button>
      <button
        className="choose-color"
        aria-label="高亮颜色"
        title="高亮颜色"
        aria-expanded={colors}
        onClick={() => setColors(!colors)}
      >
        <ChevronDown />
      </button>
      <button
        aria-label="下划线"
        title="下划线"
        onClick={() => run(() => markup("underline"))}
      >
        <Underline />
      </button>
      <button
        aria-label="删除线"
        title="删除线"
        onClick={() => run(() => markup("strike"))}
      >
        <Strikethrough />
      </button>
      <button aria-label="批注" title="批注" onClick={() => run(note)}>
        <MessageSquarePlus />
        <span>批注</span>
      </button>
      <i />
      {showTranslate && (
        <button
          aria-label="翻译选段"
          title="翻译"
          onClick={() => run(translate)}
        >
          <Languages />
          <span>翻译</span>
        </button>
      )}
      <button
        aria-label="问 AI"
        className="ask-pick"
        title="问 AI"
        onClick={() => run(ask)}
      >
        <MessagesSquare />
        <span>问 AI</span>
      </button>
      {showTranslate && (
        <>
          <i />
          <button
            aria-label="划词自动翻译"
            className="auto-pick"
            title={auto ? "划词自动翻译已开启" : "划词自动翻译已关闭"}
            aria-pressed={auto}
            onClick={toggle}
          >
            <b>{auto && <Check />}</b>自动译
          </button>
        </>
      )}
      {colors && (
        <div role="group" className="mark-palette" aria-label="高亮颜色选择">
          {palette.map((c) => (
            <button
              key={c}
              style={{ background: c }}
              aria-label={"高亮 " + c}
              onClick={() => run(() => markup("highlight", c))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
