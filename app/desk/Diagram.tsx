"use client";
import { readLocal, saveLocal } from "./data";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Expand, Minus, Network, Plus, Scan, X } from "lucide-react";
import FlowGraphic, { type FlowSelection } from "./FlowGraphic";
import type { Drawing } from "./flowLayout";
import type { FlowDB } from "mermaid/dist/diagrams/flowchart/flowDb.js";
import "./diagram.css";
import { diagramSource, quoteFlowLabels } from "./diagramText";

let apiPromise: Promise<(typeof import("mermaid"))["default"]> | undefined;
let nextId = 0;
function engine() {
  return (apiPromise ??= import("mermaid")
    .then(({ default: api }) => {
      api.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        maxTextSize: 16000,
        htmlLabels: false,
        flowchart: {
          htmlLabels: false,
          padding: 16,
          nodeSpacing: 28,
          rankSpacing: 44,
          curve: "basis",
        },
        theme: "base",
        themeVariables: {
          primaryColor: "#edf4ff",
          primaryBorderColor: "#8eade5",
          primaryTextColor: "#20375a",
          secondaryColor: "#e3f6f1",
          tertiaryColor: "#f5f3ff",
          lineColor: "#6584a1",
          clusterBkg: "#f6f9fe",
          clusterBorder: "#cbd9ef",
          edgeLabelBackground: "#ffffff",
          fontSize: "15px",
        },
        fontFamily: "system-ui, sans-serif",
      });
      return api;
    })
    .catch((err) => {
      apiPromise = undefined;
      throw err;
    }));
}

type Chart = { svg: string } | { compact: Drawing; wide: Drawing };
async function draw(source: string): Promise<Chart | null> {
  const code = diagramSource(source);
  if (!code) return null;
  const api = await engine();
  const variants = new Set([code, quoteFlowLabels(code)]);
  for (const input of variants) {
    if (!(await api.parse(input, { suppressErrors: true }))) continue;
    if (/^(?:flowchart|graph)\b/.test(input)) {
      try {
        const { flowViews } = await import("./flowLayout");
        const { db } = await api.mermaidAPI.getDiagramFromText(input);
        const views = flowViews(db as FlowDB);
        if (views) return views;
      } catch {
        // Preserve the native renderer for diagrams outside the supported subset.
      }
    }
    // Mermaid measures a live SVG. Its default body child changes the window
    // scrollbar and makes the PDF viewer refit the page during every draw.
    const host = document.createElement("div");
    host.className = "diagram-measure";
    host.setAttribute("aria-hidden", "true");
    document.body.appendChild(host);
    try {
      const { svg } = await api.render("readerDiagram" + ++nextId, input, host);
      return { svg };
    } finally {
      host.remove();
    }
  }
  return null;
}

type Repair = { source: string; diagram: string };
function savedRepairs(): Repair[] {
  try {
    const rows: unknown = readLocal("diagramRepairs", []);
    return Array.isArray(rows)
      ? rows
          .filter(
            (r) =>
              typeof r?.source === "string" && typeof r.diagram === "string",
          )
          .slice(-16)
      : [];
  } catch {
    return [];
  }
}
type Frame = { source: string; chart: Chart };
function Graphic({
  chart,
  expanded = false,
  selection,
}: {
  chart: Chart;
  expanded?: boolean;
  selection: FlowSelection;
}) {
  const image = useRef<HTMLDivElement>(null);
  const [roomy, setRoomy] = useState(false);
  useLayoutEffect(() => {
    const preview = image.current?.parentElement;
    if (expanded || !preview || "svg" in chart) return;
    const resize = new ResizeObserver(([entry]) => {
      setRoomy(
        entry.contentRect.width >= Math.max(490, chart.wide.width * 0.92),
      );
    });
    resize.observe(preview);
    return () => resize.disconnect();
  }, [expanded, chart]);
  if ("svg" in chart)
    return (
      <div
        className="diagram-image"
        dangerouslySetInnerHTML={{ __html: chart.svg }}
      />
    );
  const drawing = expanded || roomy ? chart.wide : chart.compact;
  return (
    <div
      className="diagram-image"
      ref={image}
      style={
        expanded
          ? undefined
          : {
              minWidth: drawing.width * 0.91,
              maxWidth: drawing.width * (roomy ? 1.28 : 1.08),
            }
      }
    >
      <FlowGraphic drawing={drawing} selection={selection} />
    </div>
  );
}

function DiagramViewer({
  chart,
  onClose,
  selection,
}: {
  selection: FlowSelection;
  chart: Chart;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const scale = zoom ?? fitScale;
  const drag = useRef<{ x: number; y: number } | null>(null);
  const zoomBy = (step: number) =>
    setZoom((z) =>
      Math.min(
        4,
        Math.max(0.1, Math.round(((z ?? fitScale) + step) * 100) / 100),
      ),
    );
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  useLayoutEffect(() => {
    const view = viewport.current;
    const svg = view?.querySelector("svg");
    if (!view || !svg) return;
    const { width, height } = svg.viewBox.baseVal;
    if (!width || !height) return;
    function fit(el: HTMLDivElement) {
      if (!el.clientWidth || !el.clientHeight) return;
      const cx = (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth;
      const cy = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight;
      const fit = Math.min(
        1.85,
        el.clientWidth / width,
        el.clientHeight / height,
      );
      setFitScale(fit);
      el.style.setProperty("--chart-width", width * (zoom ?? fit) + "px");
      el.scrollLeft = cx * el.scrollWidth - el.clientWidth / 2;
      el.scrollTop = cy * el.scrollHeight - el.clientHeight / 2;
      el.classList.toggle(
        "can-pan",
        el.scrollWidth > el.clientWidth + 1 ||
          el.scrollHeight > el.clientHeight + 1,
      );
    }
    fit(view);
    const resize = new ResizeObserver(() => fit(view));
    resize.observe(view);
    return () => resize.disconnect();
  }, [zoom]);
  return (
    <dialog
      ref={dialog}
      className="diagram-dialog"
      aria-label="放大图表"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) dialog.current?.close();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "+" || e.key === "=") zoomBy(0.25);
        else if (e.key === "-") zoomBy(-0.25);
        else if (e.key === "0") setZoom(null);
        else return;
        e.preventDefault();
      }}
    >
      <div className="diagram-sheet">
        <header>
          <strong>
            <Network />
            {"svg" in chart ? "图表" : "流程图"}
          </strong>
          <div className="diagram-zoom">
            <button
              type="button"
              aria-label="缩小"
              title="缩小 (−)"
              disabled={scale <= 0.1}
              onClick={() => zoomBy(-0.25)}
            >
              <Minus />
            </button>
            <button
              type="button"
              aria-label="原始大小"
              title="原始大小"
              onClick={() => setZoom(1)}
            >
              {Math.round(scale * 100)}%
            </button>
            <button
              type="button"
              aria-label="放大"
              title="放大 (+)"
              disabled={scale >= 4}
              onClick={() => zoomBy(0.25)}
            >
              <Plus />
            </button>
          </div>
          <button
            type="button"
            title="适应窗口 (0)"
            aria-label="适应窗口"
            onClick={() => setZoom(null)}
          >
            <Scan />
          </button>
          <button
            className="diagram-close"
            type="button"
            aria-label="关闭图表"
            title="关闭 (Esc)"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </header>
        <div
          className="diagram-viewport"
          onClick={(e) => {
            if (
              e.target === e.currentTarget &&
              !e.currentTarget.classList.contains("can-pan")
            )
              selection[1](null);
          }}
          ref={viewport}
          tabIndex={0}
          aria-label="图表画布"
          onPointerDown={(e) => {
            const el = e.currentTarget;
            if (
              e.button !== 0 ||
              e.pointerType === "touch" ||
              !el.classList.contains("can-pan") ||
              (e.target as Element).closest(".node")
            )
              return;
            drag.current = {
              x: e.clientX + el.scrollLeft,
              y: e.clientY + el.scrollTop,
            };
            el.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            e.currentTarget.scrollLeft = drag.current.x - e.clientX;
            e.currentTarget.scrollTop = drag.current.y - e.clientY;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <Graphic chart={chart} expanded selection={selection} />
        </div>
      </div>
    </dialog>
  );
}
function Diagram({ source }: { source: string | null }) {
  const selection = useState<number | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [failed, setFailed] = useState<string | undefined>();
  const [repaired] = useState<Repair | undefined>(() =>
    savedRepairs().find((r) => r.source === source),
  );
  const [repairError, setRepairError] = useState("");
  const [repairing, setRepairing] = useState(false);
  const repairRequest = useRef<AbortController | null>(null);
  const [attempt, retry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const placeholder = useRef<HTMLDivElement>(null);
  const [inlineHeight, setInlineHeight] = useState(0);
  const input = repaired?.source === source ? repaired.diagram : source;

  useEffect(() => {
    if (input === null) return;
    let active = true;
    void draw(input)
      .catch(() => null)
      .then((chart) => {
        if (!active) return;
        if (chart) setFrame({ source: input, chart });
        else setFailed(input);
      });
    return () => {
      active = false;
    };
  }, [input, attempt]);
  useEffect(() => () => repairRequest.current?.abort(), [source]);
  const chart = frame?.source === input ? frame.chart : null;
  const invalid = failed === input && !chart;

  async function repair() {
    if (source === null || input === null) return;
    repairRequest.current?.abort();
    const ctrl = new AbortController();
    repairRequest.current = ctrl;
    setRepairing(true);
    setRepairError("");
    try {
      const res = await fetch("/api/reader/repair-diagram", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source }),
      });
      if (!res.ok) throw Error();
      const { diagram } = (await res.json()) as { diagram: string };
      const rendered = await draw(diagram);
      if (!rendered) throw Error();
      if (ctrl.signal.aborted) return;
      const fix = { source, diagram };
      try {
        saveLocal(
          "diagramRepairs",
          [...savedRepairs().filter((r) => r.source !== source), fix].slice(
            -16,
          ),
        );
      } catch {
        /* The current session can still show the repair. */
      }
      setFrame({ source: input, chart: rendered });
    } catch {
      if (!ctrl.signal.aborted) setRepairError("未能修复图表，可以重试。");
    } finally {
      if (!ctrl.signal.aborted) setRepairing(false);
    }
  }
  function expand() {
    setInlineHeight(placeholder.current?.offsetHeight || 0);
    setExpanded(true);
  }
  return (
    <figure
      className="paper-diagram"
      aria-label="回答中的图表"
      data-render-state={invalid ? "error" : chart ? "ready" : "loading"}
    >
      {chart ? (
        <>
          <div className="diagram-toolbar">
            <strong>
              <Network />
              {"svg" in chart ? "图表" : "流程图"}
            </strong>
            <button type="button" onClick={expand}>
              <Expand size={14} />
              放大图表
            </button>
          </div>
          <div
            className="diagram-preview"
            ref={placeholder}
            style={expanded ? { height: inlineHeight } : undefined}
          >
            {!expanded && <Graphic chart={chart} selection={selection} />}
          </div>
        </>
      ) : invalid ? (
        <>
          <figcaption>{repairError || "图表未能绘制。"}</figcaption>
          <div className="diagram-tools">
            <button type="button" disabled={repairing} onClick={repair}>
              {repairing ? "正在修复…" : "让助手修复图表"}
            </button>
            <button
              type="button"
              disabled={repairing}
              onClick={() => {
                setFailed(undefined);
                retry((n) => n + 1);
              }}
            >
              重新绘制
            </button>
          </div>
          <details>
            <summary>查看图表源码</summary>
            <pre>{source}</pre>
          </details>
        </>
      ) : (
        <figcaption>正在绘图…</figcaption>
      )}
      {expanded && chart && (
        <DiagramViewer
          chart={chart}
          selection={selection}
          onClose={() => setExpanded(false)}
        />
      )}
    </figure>
  );
}

// Retain the same SVG subtree while subsequent tokens arrive.
export default memo(Diagram);
