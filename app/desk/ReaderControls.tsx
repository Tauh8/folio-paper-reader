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
  GalleryVerticalEnd,
  Maximize2,
  Minimize2,
  X,
  Minus,
  Plus,
} from "lucide-react";
import { readLocal, saveLocal, type Paper } from "./data";
import Popover from "./Popover";
import type {
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist/types/src/display/api";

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

export function PanelWidthToggle() {
  const btnRef = useRef<HTMLButtonElement>(null);
  const previousWidth = useRef<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(true);

  useLayoutEffect(() => {
    const panel = btnRef.current?.closest(
      ".assistant-panel",
    ) as HTMLElement | null;
    if (!panel) return;
    const sync = () => {
      const limit = maxWidth(panel);
      const target = Math.min(
        limit,
        Math.max(460, Math.round(window.innerWidth * 0.44)),
      );
      const current = Math.round(panel.getBoundingClientRect().width);
      setCanExpand(limit > minWidth + 32);
      setExpanded(limit > minWidth + 32 && current >= target - 20);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(panel);
    if (panel.previousElementSibling)
      observer.observe(panel.previousElementSibling);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, []);

  if (!canExpand) return null;

  function toggle() {
    const panel = btnRef.current?.closest(
      ".assistant-panel",
    ) as HTMLElement | null;
    if (!panel) return;
    const limit = maxWidth(panel);
    const target = Math.min(
      limit,
      Math.max(460, Math.round(window.innerWidth * 0.44)),
    );
    const current = Math.round(panel.getBoundingClientRect().width);
    if (expanded) {
      const restore =
        previousWidth.current && previousWidth.current < target - 20
          ? Math.max(minWidth, Math.min(limit, previousWidth.current))
          : 0;
      if (restore) {
        panel.style.setProperty("--panel-size", restore + "px");
      } else {
        panel.style.removeProperty("--panel-size");
      }
      try {
        saveLocal(widthKey, restore);
      } catch {}
    } else {
      previousWidth.current = current;
      const next = Math.max(minWidth, Math.min(limit, target));
      panel.style.setProperty("--panel-size", next + "px");
      try {
        saveLocal(widthKey, next);
      } catch {}
    }
  }

  return (
    <button
      ref={btnRef}
      type="button"
      className="panel-width-toggle"
      aria-pressed={expanded}
      aria-label={expanded ? "恢复侧栏宽度" : "加宽侧栏"}
      title={expanded ? "恢复侧栏宽度" : "加宽侧栏以便阅读长公式和表格"}
      onClick={toggle}
    >
      {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
    </button>
  );
}
// Thumbnails share the reader's PDF but never borrow its selection or text layers.
function Thumbnails({
  doc,
  page,
  open,
}: {
  doc: PDFDocumentProxy;
  page: number;
  open: (n: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = host.current!;
    const active = new Map<HTMLCanvasElement, { job?: RenderTask }>();
    async function draw(canvas: HTMLCanvasElement) {
      if (active.has(canvas)) return;
      const entry: { job?: RenderTask } = {};
      active.set(canvas, entry);
      try {
        const sheet = await doc.getPage(Number(canvas.dataset.num));
        if (active.get(canvas) !== entry) return;
        const unit = sheet.getViewport({ scale: 1 });
        const viewport = sheet.getViewport({
          scale: Math.min(192 / unit.width, 268 / unit.height),
        });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        entry.job = sheet.render({ canvas, viewport });
        await entry.job.promise;
      } catch {
        // Keep the page number navigable even if a preview can't be drawn.
      } finally {
        entry.job = undefined;
      }
    }
    function release(canvas: HTMLCanvasElement) {
      active.get(canvas)?.job?.cancel();
      active.delete(canvas);
      canvas.width = 0;
      canvas.height = 0;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const canvas = entry.target as HTMLCanvasElement;
          if (entry.isIntersecting) void draw(canvas);
          else if (active.has(canvas)) release(canvas);
        }
      },
      { root, rootMargin: "180px 0px" },
    );
    root.querySelectorAll("canvas").forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      active.forEach((_, canvas) => release(canvas));
    };
  }, [doc]);
  return (
    <div className="reader-thumbnails" ref={host}>
      {Array.from({ length: doc.numPages }, (_, i) => i + 1).map((n) => (
        <button
          key={n}
          aria-label={"转到第 " + n + " 页"}
          aria-current={page === n ? "page" : undefined}
          className={page === n ? "current" : ""}
          onClick={() => open(n)}
        >
          <canvas aria-hidden="true" data-num={n} width={0} height={0} />
          <span>{n}</span>
        </button>
      ))}
    </div>
  );
}
export function ReaderOutline({
  doc,
  paper,
  page,
  total,
  go,
  close,
}: {
  doc: PDFDocumentProxy | null;
  paper: Paper;
  page: number;
  total: number;
  go: (n: number) => void;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const { outline } = paper;
  const [thumbs, showThumbs] = useState(true);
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
  }, [current, total, thumbs, page]);
  return (
    <aside
      className={"outline" + (thumbs ? " with-thumbs" : "")}
      id="reader-outline"
      aria-label="文献大纲"
      ref={panel}
    >
      <div className="outline-modes">
        <div className="folio-segment">
          <button
            aria-label="页面缩略图"
            title="页面缩略图"
            aria-pressed={thumbs}
            onClick={() => showThumbs(true)}
          >
            <GalleryVerticalEnd />
          </button>
          <button
            aria-label="章节大纲"
            title="章节大纲"
            aria-pressed={!thumbs}
            onClick={() => showThumbs(false)}
          >
            <ListTree />
          </button>
        </div>
        <button
          className="icon-btn"
          onClick={close}
          title="关闭大纲"
          aria-label="关闭大纲"
        >
          <X />
        </button>
      </div>
      {thumbs ? (
        doc && (
          <Thumbnails
            doc={doc}
            page={page}
            open={(n) => {
              go(n);
              if (window.innerWidth <= 1100) close();
            }}
          />
        )
      ) : (
        <>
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
                  paddingLeft:
                    12 + (Math.min(3, Math.max(1, o.level)) - 1) * 12,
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
        </>
      )}
    </aside>
  );
}
