"use client";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import katex from "katex";
import "katex/dist/katex.min.css";
import { Check, Copy, Maximize2, X } from "lucide-react";
import { diagramInCode, prepareMarkdown } from "./diagramText";
import Diagram from "./Diagram";
import { parseInternalHref } from "./markdownLinks";
import {
  formatUrlHint,
  normalizeExternalUrl,
  openExternalUrl,
} from "./openExternal";

function renderKatexHtml(latex: string, displayMode: boolean): string {
  const trimmed = latex.trim();
  if (!trimmed) return "";
  try {
    return katex.renderToString(trimmed, {
      displayMode,
      trust: false,
      strict: "ignore",
      throwOnError: false,
    });
  } catch {
    return "";
  }
}

function classListOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  return [];
}

function extractText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number")
    return String(children);
  if (Array.isArray(children)) return children.map(extractText).join("");
  return "";
}

function serializeTableText(root: HTMLElement | null): string {
  const table = root?.querySelector("table");
  if (!table) return "";
  const rows = Array.from(table.querySelectorAll("tr"));
  return rows
    .map((tr) =>
      Array.from(tr.querySelectorAll("th, td"))
        .map((cell) => {
          const clone = cell.cloneNode(true) as HTMLElement;
          // Prefer raw LaTeX annotations over duplicated MathML + visual HTML text.
          clone.querySelectorAll(".katex").forEach((k) => {
            const tex = k
              .querySelector('annotation[encoding="application/x-tex"]')
              ?.textContent?.trim();
            k.replaceWith(tex ? `$${tex}$` : (k.textContent ?? ""));
          });
          return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
        })
        .join("\t"),
    )
    .join("\n");
}

function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return Promise.resolve(false);
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text),
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

type ScrollKind = "math" | "table" | "code";

function ZoomModal({
  title,
  kind,
  onCopy,
  copied,
  onClose,
  children,
}: {
  title: string;
  kind: "math" | "table";
  onCopy?: () => void;
  copied: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="md-zoom-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="md-zoom-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-kind={kind}
      >
        <div className="md-zoom-head">
          <strong>{title}</strong>
          <div className="md-zoom-actions">
            {onCopy && (
              <button
                type="button"
                className="md-zoom-copy"
                onClick={onCopy}
                title={kind === "math" ? "复制 LaTeX 公式" : "复制表格内容"}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>
                  {copied
                    ? "已复制"
                    : kind === "math"
                      ? "复制 LaTeX"
                      : "复制表格"}
                </span>
              </button>
            )}
            <button
              type="button"
              className="md-zoom-close"
              onClick={onClose}
              aria-label="关闭大图查看"
              title="关闭 (Esc)"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="md-zoom-body paper-markdown">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

function ScrollableBlock({
  kind,
  copyText,
  zoomContent,
  children,
}: {
  kind: ScrollKind;
  copyText?: string;
  zoomContent?: ReactNode;
  children: ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({
    pannable: false,
    left: false,
    right: false,
  });
  const [dragging, setDragging] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState(false);
  const dragState = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startX: number;
    startScroll: number;
  } | null>(null);
  const copyTimer = useRef<number | null>(null);

  const measure = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    const pannable = maxScroll > 2;
    const left = pannable && el.scrollLeft > 2;
    const right = pannable && el.scrollLeft < maxScroll - 2;
    setOverflow((prev) =>
      prev.pannable === pannable && prev.left === left && prev.right === right
        ? prev
        : { pannable, left, right },
    );
  }, []);

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [measure, children]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const canDragPan = kind === "math" || kind === "table";

  const handleCopy = useCallback(() => {
    const payload =
      copyText ??
      (kind === "table"
        ? serializeTableText(trackRef.current)
        : (trackRef.current?.textContent?.trim() ?? ""));
    if (!payload) return;
    void copyToClipboard(payload).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    });
  }, [copyText, kind]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDragPan || !overflow.pannable) return;
    if (e.button !== 0 || e.pointerType === "touch") return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) return;
    const el = trackRef.current;
    if (!el) return;
    dragState.current = {
      active: true,
      moved: false,
      pointerId: e.pointerId,
      startX: e.clientX,
      startScroll: el.scrollLeft,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = dragState.current;
    const el = trackRef.current;
    if (!state?.active || !el || state.pointerId !== e.pointerId) return;
    const dx = e.clientX - state.startX;
    if (!state.moved && Math.abs(dx) > 4) {
      state.moved = true;
      setDragging(true);
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
      window.getSelection()?.removeAllRanges();
    }
    if (state.moved) {
      e.preventDefault();
      el.scrollLeft = state.startScroll - dx;
      measure();
    }
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const state = dragState.current;
    const el = trackRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    if (state.moved && el?.hasPointerCapture?.(e.pointerId)) {
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {}
    }
    dragState.current = null;
    if (state.moved) setDragging(false);
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = trackRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 2) return;
    if (e.shiftKey && Math.abs(e.deltaY) > 0) {
      el.scrollLeft += e.deltaY;
      e.preventDefault();
      measure();
    }
  };

  const showTools = kind === "math" || kind === "table";

  return (
    <div
      className="md-scroll-shell"
      data-kind={kind}
      data-pannable={overflow.pannable ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      data-fade-left={overflow.left ? "true" : undefined}
      data-fade-right={overflow.right ? "true" : undefined}
    >
      <div
        ref={trackRef}
        className="md-scroll-track"
        title={
          overflow.pannable && canDragPan ? "左右拖动查看完整内容" : undefined
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={onWheel}
      >
        {children}
      </div>
      {showTools && (
        <div className="md-block-tools">
          <button
            type="button"
            className="md-block-btn"
            onClick={handleCopy}
            aria-label={kind === "math" ? "复制公式" : "复制表格"}
            title={
              copied ? "已复制" : kind === "math" ? "复制 LaTeX" : "复制表格"
            }
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
          <button
            type="button"
            className="md-block-btn md-zoom-btn"
            onClick={() => setZoomed(true)}
            aria-label={kind === "math" ? "放大查看公式" : "放大查看表格"}
            title="放大查看"
          >
            <Maximize2 size={12} />
          </button>
        </div>
      )}
      {zoomed && showTools && (
        <ZoomModal
          title={kind === "math" ? "公式详情" : "表格详情"}
          kind={kind}
          onCopy={handleCopy}
          copied={copied}
          onClose={() => setZoomed(false)}
        >
          {zoomContent ?? children}
        </ZoomModal>
      )}
    </div>
  );
}

function DisplayMath({ latex }: { latex: string }) {
  const html = useMemo(() => renderKatexHtml(latex, true), [latex]);
  if (!html) {
    return (
      <ScrollableBlock kind="code">
        <pre>
          <code>{latex}</code>
        </pre>
      </ScrollableBlock>
    );
  }
  const node = (
    <div className="md-math-block" dangerouslySetInnerHTML={{ __html: html }} />
  );
  return (
    <ScrollableBlock kind="math" copyText={latex.trim()} zoomContent={node}>
      {node}
    </ScrollableBlock>
  );
}

function InlineMath({ latex }: { latex: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  const dragState = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startX: number;
    startScroll: number;
  } | null>(null);
  const html = useMemo(() => renderKatexHtml(latex, false), [latex]);

  // Only inspect potentially wide inline math (avoids ResizeObserver overhead on `$N$`, `$v_p$`).
  const maybeWide =
    latex.length >= 16 ||
    /\\(?:frac|dfrac|tfrac|sqrt|sum|prod|int|lim|begin|left|mathop|operatorname|stackrel|overline|underline)/.test(
      latex,
    );

  useLayoutEffect(() => {
    if (!maybeWide) return;
    const el = ref.current;
    if (!el) return;
    // Table cells expand inside ScrollableBlock(table); never turn cell formulas into nested scrollers.
    if (el.closest("table")) {
      setOverflow(false);
      return;
    }
    const container = el.closest("p, li, blockquote, dd") as HTMLElement | null;
    if (!container) return;
    const check = () => {
      const limit = container.clientWidth;
      if (limit <= 0) return;
      const contentWidth = Math.max(
        el.scrollWidth,
        el.firstElementChild?.getBoundingClientRect().width ?? 0,
      );
      setOverflow(contentWidth > limit - 2);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(container);
    return () => ro.disconnect();
  }, [maybeWide, html]);

  if (!html) return <code>{latex}</code>;

  return (
    <span
      ref={ref}
      className="md-inline-math"
      data-overflow={overflow ? "true" : undefined}
      title={overflow ? "左右拖动查看完整公式" : undefined}
      onPointerDown={(e) => {
        if (!overflow || e.button !== 0 || e.pointerType === "touch") return;
        const el = ref.current;
        if (!el) return;
        dragState.current = {
          active: true,
          moved: false,
          pointerId: e.pointerId,
          startX: e.clientX,
          startScroll: el.scrollLeft,
        };
      }}
      onPointerMove={(e) => {
        const state = dragState.current;
        const el = ref.current;
        if (!state?.active || !el || state.pointerId !== e.pointerId) return;
        const dx = e.clientX - state.startX;
        if (!state.moved && Math.abs(dx) > 4) {
          state.moved = true;
          try {
            el.setPointerCapture(e.pointerId);
          } catch {}
          window.getSelection()?.removeAllRanges();
        }
        if (state.moved) {
          e.preventDefault();
          el.scrollLeft = state.startScroll - dx;
        }
      }}
      onPointerUp={(e) => {
        const state = dragState.current;
        const el = ref.current;
        if (!state || state.pointerId !== e.pointerId) return;
        if (state.moved && el?.hasPointerCapture?.(e.pointerId)) {
          try {
            el.releasePointerCapture(e.pointerId);
          } catch {}
        }
        dragState.current = null;
      }}
      onPointerCancel={() => {
        dragState.current = null;
      }}
      onWheel={(e) => {
        const el = ref.current;
        if (!overflow || !el || el.scrollWidth <= el.clientWidth + 2) return;
        if (e.shiftKey && Math.abs(e.deltaY) > 0) {
          el.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

const OpenFence = createContext<number | undefined>(undefined);
const CodeBlock: Components["pre"] = ({ node, children }) => {
  const openLine = useContext(OpenFence);
  const code = node?.children[0];
  if (code?.type === "element" && code.tagName === "code") {
    const classes = classListOf(code.properties.className);
    const text = code.children[0];
    const source = text?.type === "text" ? text.value.trimEnd() : "";
    if (classes.includes("math-display") || classes.includes("language-math")) {
      return <DisplayMath latex={source} />;
    }
    const language = classes.find((c) => c.startsWith("language-")) ?? "";
    if (diagramInCode(language.replace(/^language-/, ""), source)) {
      const incomplete =
        openLine !== undefined && node?.position?.start.line === openLine;
      return <Diagram source={incomplete ? null : source} />;
    }
  }
  return (
    <ScrollableBlock kind="code">
      <pre>{children}</pre>
    </ScrollableBlock>
  );
};

const InlineCode: Components["code"] = ({ className, children, ...rest }) => {
  const classes = classListOf(className);
  if (classes.includes("math-inline") || classes.includes("language-math")) {
    return <InlineMath latex={extractText(children)} />;
  }
  return (
    <code className={className} {...rest}>
      {children}
    </code>
  );
};

const TableBlock: Components["table"] = ({ children }) => {
  const table = <table>{children}</table>;
  return (
    <ScrollableBlock kind="table" zoomContent={table}>
      {table}
    </ScrollableBlock>
  );
};

type Jump = (page: number, quote?: string) => void;
type JumpDest = (page: number, fraction?: number) => void;
const PageJump = createContext<Jump | undefined>(undefined);
const DestJump = createContext<JumpDest | undefined>(undefined);
const Citation: Components["a"] = ({ href, children, title }) => {
  const go = useContext(PageJump);
  const goDest = useContext(DestJump);
  if (!href) return <span>{children}</span>;
  const internal = parseInternalHref(href);
  if (internal) {
    if (goDest) {
      return (
        <button
          type="button"
          className="citation md-internal-link"
          title={title || `跳转到第 ${internal.page} 页`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            goDest(internal.page, internal.y);
          }}
        >
          {children}
        </button>
      );
    }
    if (go) {
      return (
        <button
          type="button"
          className="citation"
          title={title || `跳转到第 ${internal.page} 页`}
          onClick={() => go(internal.page, title || undefined)}
        >
          {children}
        </button>
      );
    }
    return <span>{children}</span>;
  }
  const external = normalizeExternalUrl(href);
  if (!external) return <span>{children}</span>;
  return (
    <a
      href={external}
      target="_blank"
      rel="noopener noreferrer"
      className="md-external-link"
      title={title || `打开链接 · ${formatUrlHint(external)}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openExternalUrl(external);
      }}
    >
      {children}
    </a>
  );
};

export default memo(function Markdown({
  text,
  pending = false,
  go,
  onJumpDest,
}: {
  text: string;
  pending?: boolean;
  go?: Jump;
  onJumpDest?: JumpDest;
}) {
  const { markdown, openLine } = prepareMarkdown(text);
  return (
    <div className="paper-markdown">
      <PageJump.Provider value={go}>
        <DestJump.Provider value={onJumpDest}>
          <OpenFence.Provider value={pending ? openLine : undefined}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath]}
              components={{
                pre: CodeBlock,
                code: InlineCode,
                table: TableBlock,
                // Do not load tracking pixels or URLs suggested by document text.
                img: ({ alt }) => (alt ? <span>{alt}</span> : null),
                a: Citation,
              }}
            >
              {markdown}
            </ReactMarkdown>
          </OpenFence.Provider>
        </DestJump.Provider>
      </PageJump.Provider>
    </div>
  );
});
