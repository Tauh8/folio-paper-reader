"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Expand, X } from "lucide-react";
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
        flowchart: { htmlLabels: false },
        theme: "neutral",
        fontFamily: "system-ui, sans-serif",
      });
      return api;
    })
    .catch((err) => {
      apiPromise = undefined;
      throw err;
    }));
}

async function draw(source: string, pending: boolean) {
  const code = diagramSource(source);
  if (!code) return "";
  const api = await engine();
  const variants = new Set([code, quoteFlowLabels(code)]);
  if (pending && code.includes("\n")) {
    const completeLines = code.slice(0, code.lastIndexOf("\n"));
    variants.add(completeLines);
    variants.add(quoteFlowLabels(completeLines));
  }
  for (const input of variants) {
    if (await api.parse(input, { suppressErrors: true })) {
      const { svg } = await api.render("readerDiagram" + ++nextId, input);
      return svg;
    }
  }
  return "";
}

type Repair = { source: string; diagram: string };
function savedRepairs(): Repair[] {
  try {
    const rows: unknown = JSON.parse(
      localStorage.getItem("whale.diagramRepairs") || "[]",
    );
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
type Frame = { source: string; svg: string; preview?: boolean };
export default function Diagram({
  source,
  pending,
}: {
  source: string;
  pending: boolean;
}) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [failed, setFailed] = useState("");
  const [repaired, setRepaired] = useState<Repair | undefined>(() =>
    savedRepairs().find((r) => r.source === source),
  );
  const [repairError, setRepairError] = useState("");
  const [repairing, setRepairing] = useState(false);
  const repairRequest = useRef<AbortController | null>(null);
  const [attempt, retry] = useState(0);
  const [expanded, setExpanded] = useState(false),
    [actual, setActual] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const placeholder = useRef<HTMLDivElement>(null);
  const [inlineHeight, setInlineHeight] = useState(0);
  const input = repaired?.source === source ? repaired.diagram : source;
  const [inlineWidth, setInlineWidth] = useState(0);
  const queue = useRef<() => void>(() => {});
  const getLatest = useEffectEvent(() => ({ input, pending, attempt }));
  useEffect(() => {
    let active = true,
      running = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function run() {
      timer = undefined;
      if (!active) return;
      running = true;
      const job = getLatest();
      let rendered = "";
      try {
        rendered = await draw(job.input, job.pending);
      } catch {
        /* Retry remains available. */
      }
      if (!active) return;
      const now = getLatest();
      const current =
        job.input === now.input &&
        job.pending === now.pending &&
        job.attempt === now.attempt;
      if (
        rendered &&
        (current || (now.pending && now.input.startsWith(job.input)))
      )
        setFrame({ source: job.input, svg: rendered, preview: job.pending });
      if (current) setFailed(rendered || job.pending ? "" : job.input);
      running = false;
      if (!current) schedule();
    }
    function schedule() {
      if (!running && timer === undefined)
        timer = setTimeout(run, getLatest().pending ? 220 : 0);
    }
    queue.current = schedule;
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    queue.current();
  }, [input, pending, attempt]);
  useEffect(() => {
    if (expanded) dialog.current?.showModal();
  }, [expanded]);
  useEffect(() => () => repairRequest.current?.abort(), [source]);
  const svg =
    frame && (pending || failed !== input) && input.startsWith(frame.source)
      ? frame.svg
      : "";
  const invalid = !pending && failed === input && !svg;

  async function repair() {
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
      const rendered = await draw(diagram, false);
      if (!rendered) throw Error();
      if (ctrl.signal.aborted) return;
      const fix = { source, diagram };
      try {
        localStorage.setItem(
          "whale.diagramRepairs",
          JSON.stringify(
            [...savedRepairs().filter((r) => r.source !== source), fix].slice(
              -16,
            ),
          ),
        );
      } catch {
        /* The current session can still show the repair. */
      }
      setRepaired(fix);
      setFrame({ source: diagram, svg: rendered });
    } catch {
      if (!ctrl.signal.aborted) setRepairError("未能修复图表，可以重试。");
    } finally {
      if (!ctrl.signal.aborted) setRepairing(false);
    }
  }
  function expand() {
    setInlineHeight(placeholder.current?.offsetHeight || 0);
    setActual(false);
    setExpanded(true);
    setInlineWidth(
      placeholder.current?.querySelector("svg")?.viewBox.baseVal.width || 0,
    );
  }
  return (
    <figure
      className="paper-diagram"
      aria-label="回答中的图表"
      data-render-state={
        invalid
          ? "error"
          : !svg
            ? "loading"
            : frame?.preview || frame?.source !== input
              ? "preview"
              : "ready"
      }
    >
      {svg ? (
        <>
          <div className="diagram-toolbar">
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
            {!expanded && (
              <div
                className="diagram-image"
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            )}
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
                setFailed("");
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
      {expanded && (
        <dialog
          ref={dialog}
          className="diagram-dialog"
          aria-label="放大图表"
          onClose={() => setExpanded(false)}
          onClick={(e) => {
            if (e.target === e.currentTarget) dialog.current?.close();
          }}
        >
          <div className="diagram-sheet">
            <header>
              <strong>图表</strong>
              <button type="button" onClick={() => setActual((v) => !v)}>
                {actual ? "适应宽度" : "原始大小"}
              </button>
              <button
                className="diagram-close"
                type="button"
                aria-label="关闭图表"
                onClick={() => dialog.current?.close()}
              >
                <X size={18} />
              </button>
            </header>
            <div
              className={"diagram-viewport" + (actual ? " actual" : "")}
              tabIndex={0}
            >
              <div
                style={actual ? { minWidth: inlineWidth } : undefined}
                className="diagram-image"
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>
          </div>
        </dialog>
      )}
    </figure>
  );
}
