import {
  useLayoutEffect,
  useRef,
  useState,
  useEffect,
  useEffectEvent,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ListTree,
  X,
  Minus,
  Plus,
} from "lucide-react";
import { readLocal, saveLocal, type Paper } from "./data";
import Popover from "./Popover";

export function ZoomControls({
  zoom,
  change,
}: {
  zoom: number;
  change: (value: number) => void;
}) {
  const percent = Math.round(zoom * 100);
  return (
    <div className="zoom-controls" role="group" aria-label="页面缩放">
      <button
        className="icon-btn zoom-control"
        aria-label="缩小"
        title="缩小"
        disabled={percent <= 35}
        onClick={() => change(zoom - 0.15)}
      >
        <Minus />
      </button>
      <Popover
        className="zoom-menu"
        triggerClass="zoom-val"
        label={"缩放比例，当前 " + percent + "%"}
        trigger={
          <>
            {percent}% <ChevronDown />
          </>
        }
      >
        {[100, 50, 75, 90, 125, 150, 200, 300, 400].map((n) => (
          <button
            key={n}
            aria-pressed={percent === n}
            onClick={() => change(n / 100)}
          >
            {n === 100 ? "适合宽度" : n + "%"}
            {n === percent && <Check />}
          </button>
        ))}
      </Popover>
      <button
        className="icon-btn zoom-control"
        aria-label="放大"
        title="放大"
        disabled={percent >= 400}
        onClick={() => change(zoom + 0.15)}
      >
        <Plus />
      </button>
    </div>
  );
}

export function PageNavigation({
  page,
  total,
  go,
  ready,
}: {
  page: number;
  total: number;
  go: (n: number) => void;
  ready: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancel = useRef(false);
  return (
    <nav className="page-jump" aria-label="翻页">
      <button
        aria-label="上一页"
        title="上一页"
        disabled={!ready || page <= 1}
        onClick={() => go(page - 1)}
      >
        <ChevronLeft />
      </button>
      <input
        aria-label="跳转页码"
        title="输入页码，按回车跳转"
        value={draft ?? String(page)}
        inputMode="numeric"
        disabled={!ready}
        onFocus={(e) => {
          cancel.current = false;
          e.target.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (
            !cancel.current &&
            draft &&
            /^\d+$/.test(draft.trim()) &&
            Number(draft) !== page
          )
            go(Number(draft));
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" || e.key === "Enter") {
            cancel.current = e.key === "Escape";
            e.currentTarget.blur();
          }
        }}
      />
      <span>/ {total || "–"}</span>
      <button
        aria-label="下一页"
        title="下一页"
        disabled={!ready || page >= total}
        onClick={() => go(page + 1)}
      >
        <ChevronRight />
      </button>
    </nav>
  );
}

const widthKey = "reader-panel-width";
const minWidth = 284;
function maxWidth(panel: HTMLElement) {
  // Reserve a usable page and toolbar even with the outline pinned open.
  const documentLeft =
    panel.previousElementSibling?.getBoundingClientRect().left ?? 0;
  return Math.max(
    minWidth,
    Math.floor(
      Math.min(
        640,
        window.innerWidth * 0.55,
        window.innerWidth - documentLeft - 360,
      ),
    ),
  );
}

export function PanelGrip() {
  const grip = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ width: 360, max: 640 });
  useLayoutEffect(() => {
    const panel = grip.current!.parentElement!;
    const saved = readLocal<number>(widthKey, 0);
    if (Number.isFinite(saved) && saved >= minWidth && saved <= 640)
      panel.style.setProperty("--panel-size", saved + "px");
    const measure = () =>
      setRange({
        width: Math.round(panel.getBoundingClientRect().width),
        max: maxWidth(panel),
      });
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    if (panel.previousElementSibling)
      observer.observe(panel.previousElementSibling);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  function resize(value: number, save: boolean) {
    const panel = grip.current!.parentElement!;
    const width = Math.max(
      minWidth,
      Math.min(maxWidth(panel), Math.round(value)),
    );
    panel.style.setProperty("--panel-size", width + "px");
    if (save)
      try {
        saveLocal(widthKey, width);
      } catch {
        /* Keep the in-memory width. */
      }
  }
  return (
    <div
      ref={grip}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="调整阅读助手宽度"
      aria-valuemin={minWidth}
      aria-valuemax={range.max}
      aria-valuenow={range.width}
      aria-valuetext={range.width + " 像素"}
      title="拖动调整宽度，双击恢复默认"
      className="panel-grip"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          resize(range.width + (e.key === "ArrowLeft" ? 20 : -20), true);
        }
      }}
      onDoubleClick={(e) => {
        e.currentTarget.parentElement!.style.removeProperty("--panel-size");
        try {
          saveLocal(widthKey, 0);
        } catch {
          /* The restored width applies for this session. */
        }
      }}
      onPointerDown={(e) => {
        if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(
            e.currentTarget.parentElement!.getBoundingClientRect().right -
              e.clientX,
            false,
          );
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(
            e.currentTarget.parentElement!.getBoundingClientRect().width,
            true,
          );
      }}
    />
  );
}
export function ReaderOutline({
  paper,
  page,
  total,
  go,
  close,
}: {
  paper: Paper;
  page: number;
  total: number;
  go: (n: number) => void;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const { outline } = paper;
  // Page-only outlines can contain multiple headings on one page.
  const index =
    selected !== null && outline[selected]?.page === page
      ? selected
      : outline.findIndex((o) => o.page === page);
  const current = !outline.length
    ? page - 1
    : index >= 0
      ? index
      : outline.findLastIndex((o) => o.page < page);
  const dismiss = useEffectEvent(close);
  useEffect(() => {
    function outside(e: PointerEvent) {
      const target = e.target as Element;
      if (
        window.innerWidth <= 1100 &&
        !panel.current?.contains(target) &&
        !target.closest('[aria-controls="reader-outline"]')
      )
        dismiss();
    }
    function key(e: KeyboardEvent) {
      if (
        e.key !== "Escape" ||
        document.querySelector(
          'dialog[open], .desk-popover[data-open="true"]',
        ) ||
        (e.target as Element)?.closest?.("input,textarea")
      )
        return;
      dismiss();
      document
        .querySelector<HTMLButtonElement>('[aria-controls="reader-outline"]')
        ?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key);
    };
  }, []);
  useLayoutEffect(() => {
    panel.current
      ?.querySelector(".current")
      ?.scrollIntoView({ block: "nearest" });
  }, [current, total]);
  return (
    <aside
      className="outline"
      id="reader-outline"
      aria-label="文献大纲"
      ref={panel}
    >
      <div className="section-head">
        <h3>
          <ListTree />
          文献大纲
        </h3>
        <button className="icon-btn" onClick={close} aria-label="关闭大纲">
          <X />
        </button>
      </div>
      <div className="outline-list">
        {(outline.length
          ? outline
          : Array.from({ length: total }, (_, i) => ({
              title: "第 " + (i + 1) + " 页",
              page: i + 1,
              level: 1,
            }))
        ).map((o, i) => (
          <button
            key={i}
            className={i === current ? "current" : ""}
            aria-current={i === current ? "location" : undefined}
            style={{
              paddingLeft: 12 + (Math.min(3, Math.max(1, o.level)) - 1) * 12,
            }}
            onClick={() => {
              setSelected(i);
              go(o.page);
              if (window.innerWidth <= 1100) close();
            }}
          >
            {o.title}
            {!!outline.length && <small>{o.page}</small>}
          </button>
        ))}
      </div>
      {paper.sourceUrl && (
        <a href={paper.sourceUrl} target="_blank" rel="noreferrer">
          论文来源 <ExternalLink size={14} />
        </a>
      )}
    </aside>
  );
}
