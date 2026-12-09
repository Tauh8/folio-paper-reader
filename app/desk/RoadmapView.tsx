"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  Edit3,
  Folder,
  FolderSync,
  FolderTree as FolderTreeIcon,
  Layers,
  LoaderCircle,
  Map as MapIcon,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { Paper, Source } from "./data";
import { Modal } from "./Dialogs";
import {
  PRIORITY_LABELS,
  ROLE_LABELS,
  buildFallbackRoadmap,
  clusterFolderPath,
  computeReorganizationPlan,
  normalizeRoadmap,
  orderedClusters,
  orderedNodes,
  orderedStages,
  reindexRoadmap,
  roadmapToMarkdown,
  stageFolderPath,
  type FolderRoadmap,
  type HierarchyEdge,
  type RoadmapCluster,
  type RoadmapNode,
  type RoadmapPriority,
  type RoadmapStage,
} from "./roadmap";

const PRESETS = [
  {
    id: "taxonomy",
    label: "方法流派分层",
    prompt:
      "先按核心技术路线划分一级子方向，再在每个子方向内拆分为 2-4 个具体技术分支，突出流派对比与代表性里程碑。",
  },
  {
    id: "evolution",
    label: "技术演进脉络",
    prompt:
      "按基础奠基、核心架构突破、系统优化与前沿评测的演进顺序划分一级子方向与二级细分主题，突出继承与改进脉络。",
  },
  {
    id: "onboarding",
    label: "新手精读路径",
    prompt:
      "面向刚进入该领域的研究者，把综述、核心奠基方向排在前面，子方向内先必读经典再过渡到高阶改进工作。",
  },
  {
    id: "systems",
    label: "系统与工程落地",
    prompt:
      "围绕问题建模、核心算法、系统架构与性能基准划分层次结构，强调工程落地与硬件加速脉络。",
  },
];

type AgentFeedItem = {
  paperId: string;
  headline: string;
  methodFamily: string;
  readPdf: boolean;
  fromCache: boolean;
};

type AgentProgress = {
  jobId: string;
  phase: "reading" | "architect" | "assigning";
  done: number;
  total: number;
  cached: number;
  readPdfCount: number;
  concurrency: number;
  batchDone: number;
  batchTotal: number;
  message: string;
  recent: AgentFeedItem[];
};

export function RoadmapGeneratorDialog({
  folder,
  papers,
  titles,
  source,
  existing,
  close,
  onGenerated,
}: {
  folder: string;
  papers: Paper[];
  titles: Record<string, string>;
  source: Source;
  existing?: FolderRoadmap;
  close: () => void;
  onGenerated: (draft: FolderRoadmap) => void;
}) {
  const [preset, setPreset] = useState(PRESETS[0].id);
  const [instruction, setInstruction] = useState(
    existing?.instruction || PRESETS[0].prompt,
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [progress, setProgress] = useState<AgentProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const jobIdRef = useRef<string>("");

  function stopActiveJob() {
    const jid = jobIdRef.current;
    if (jid) {
      jobIdRef.current = "";
      void fetch(`/api/library/roadmap/${encodeURIComponent(jid)}/stop`, {
        method: "POST",
        headers: { "X-Reader-Action": "1" },
      }).catch(() => {});
    }
    abortRef.current?.abort();
  }

  useEffect(() => {
    return () => stopActiveJob();
  }, []);

  async function runFallbackRoute(
    payload: {
      folder: string;
      instruction: string;
      papers: {
        id: string;
        title: string;
        translatedTitle: string;
        authors: string;
        venue: string;
        year: number;
        abstract: string;
        pages: number;
        outline: string[];
      }[];
    },
    signal: AbortSignal,
  ) {
    const res = await fetch("/api/reader/roadmap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      roadmap?: unknown;
      error?: string;
    };
    if (!res.ok || !data.roadmap) {
      throw new Error(data.error || "路线图生成失败，请重试。");
    }
    return data.roadmap;
  }

  async function generateWithAI() {
    if (!papers.length) {
      setErr("当前文件夹没有论文。");
      return;
    }
    setBusy(true);
    setErr("");
    setProgress({
      jobId: "",
      phase: "reading",
      done: 0,
      total: papers.length,
      cached: 0,
      readPdfCount: 0,
      concurrency: 12,
      batchDone: 0,
      batchTotal: Math.max(1, Math.ceil(papers.length / 25)),
      message: `正在为全部 ${papers.length} 篇论文派遣独立阅读子 Agent…`,
      recent: [],
    });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    jobIdRef.current = "";

    const payload = {
      folder,
      instruction: instruction.trim(),
      papers: papers.map((p) => ({
        id: p.id,
        title: p.title,
        translatedTitle: titles[p.id] || p.translatedTitle || "",
        authors: p.authors,
        venue: p.venue,
        year: p.year,
        abstract: p.abstract || "",
        pages: p.pages || 0,
        outline: (p.outline || []).map((o) => o.title).slice(0, 12),
      })),
    };

    try {
      const res = await fetch("/api/library/roadmap", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Reader-Action": "1",
        },
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      });

      if (res.status === 404 || res.status === 503) {
        setProgress((prev) =>
          prev
            ? {
                ...prev,
                phase: "architect",
                message: `正在分批分析全部 ${papers.length} 篇论文并构建层次路线图…`,
              }
            : null,
        );
        const rawRoadmap = await runFallbackRoute(payload, ctrl.signal);
        const draft = normalizeRoadmap(
          rawRoadmap,
          folder,
          papers,
          titles,
          instruction,
        );
        onGenerated(draft);
        close();
        return;
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `路线图服务异常 (${res.status})`);
      }

      if (!res.body) {
        throw new Error("未收到路线图生成事件流，请重试。");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finishedRoadmap: unknown = null;
      let streamError = "";
      let wasStopped = false;

      const handleEvent = (ev: Record<string, unknown>) => {
        const type = String(ev.type || "");
        if (type === "stage") {
          const jid = String(ev.jobId || "");
          if (jid) jobIdRef.current = jid;
          const phase =
            ev.phase === "architect" || ev.phase === "assigning"
              ? ev.phase
              : "reading";
          setProgress((prev) => ({
            jobId: jid || prev?.jobId || "",
            phase,
            done: prev?.done ?? 0,
            total: Number(ev.total) || prev?.total || papers.length,
            cached: prev?.cached ?? 0,
            readPdfCount: prev?.readPdfCount ?? 0,
            concurrency: Number(ev.concurrency) || prev?.concurrency || 12,
            batchDone: Number(ev.batchDone) || prev?.batchDone || 0,
            batchTotal: Number(ev.batchTotal) || prev?.batchTotal || 1,
            message: String(ev.message || prev?.message || ""),
            recent: prev?.recent ?? [],
          }));
        } else if (type === "paper_done") {
          const item: AgentFeedItem = {
            paperId: String(ev.paperId || ""),
            headline: String(ev.headline || ""),
            methodFamily: String(ev.methodFamily || ""),
            readPdf: Boolean(ev.readPdf),
            fromCache: Boolean(ev.fromCache),
          };
          setProgress((prev) =>
            prev
              ? {
                  ...prev,
                  phase: "reading",
                  done: Number(ev.done) || prev.done + 1,
                  total: Number(ev.total) || prev.total,
                  cached: Number(ev.cached) || prev.cached,
                  readPdfCount: Number(ev.readPdfCount) || prev.readPdfCount,
                  recent: [item, ...prev.recent].slice(0, 5),
                }
              : prev,
          );
        } else if (type === "blueprint") {
          const stageCount = Array.isArray(ev.stages) ? ev.stages.length : 0;
          setProgress((prev) =>
            prev
              ? {
                  ...prev,
                  phase: "assigning",
                  message: `两级方向蓝图已确立（${stageCount} 个核心子方向），正在归类全部论文…`,
                }
              : prev,
          );
        } else if (type === "batch_done") {
          setProgress((prev) =>
            prev
              ? {
                  ...prev,
                  phase: "assigning",
                  batchDone: Number(ev.batchDone) || prev.batchDone + 1,
                  batchTotal: Number(ev.batchTotal) || prev.batchTotal,
                }
              : prev,
          );
        } else if (type === "done") {
          finishedRoadmap = ev.roadmap;
        } else if (type === "error") {
          streamError = String(ev.error || "多 Agent 路线图生成失败，请重试。");
        } else if (type === "stopped") {
          wasStopped = true;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) {
            try {
              handleEvent(JSON.parse(line) as Record<string, unknown>);
            } catch {
              // ignore partial line
            }
          }
          nl = buffer.indexOf("\n");
        }
        if (done) break;
      }
      if (buffer.trim()) {
        try {
          handleEvent(JSON.parse(buffer.trim()) as Record<string, unknown>);
        } catch {
          // ignore
        }
      }

      if (wasStopped) return;
      if (streamError) throw new Error(streamError);
      if (!finishedRoadmap) {
        throw new Error("未收到完整路线图结果，请重试。");
      }

      const draft = normalizeRoadmap(
        finishedRoadmap,
        folder,
        papers,
        titles,
        instruction,
      );
      jobIdRef.current = "";
      onGenerated(draft);
      close();
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setErr((e as Error).message || "路线图生成失败，请重试。");
      }
    } finally {
      jobIdRef.current = "";
      setBusy(false);
    }
  }

  function generateOffline() {
    const draft = buildFallbackRoadmap(folder, papers, titles, instruction);
    onGenerated(draft);
    close();
  }

  const overallPct = progress
    ? progress.phase === "reading"
      ? Math.round((progress.done / Math.max(1, progress.total)) * 75)
      : progress.phase === "architect"
        ? 80
        : 82 +
          Math.round(
            (progress.batchDone / Math.max(1, progress.batchTotal)) * 16,
          )
    : 0;

  return (
    <Modal
      title={existing ? "重新规划研究路线图" : "生成文件夹研究路线图"}
      onClose={() => {
        if (busy) {
          stopActiveJob();
          setBusy(false);
          setProgress(null);
        }
        close();
      }}
    >
      <div className="dialog-body roadmap-gen-dialog">
        <div className="roadmap-gen-summary">
          <span className="roadmap-gen-icon">
            <Compass size={18} />
          </span>
          <div>
            <strong>{folder}</strong>
            <p>
              共 {papers.length} 篇文献 · 为每篇论文派遣独立子 Agent
              精读后，构建「宏观子方向 → 细分子方向 → 精读论文」三级可下钻导图。
            </p>
          </div>
        </div>

        {!busy ? (
          <>
            <div className="roadmap-presets">
              <span className="roadmap-field-label">编排风格</span>
              <div className="roadmap-preset-grid">
                {PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={preset === item.id ? "active" : ""}
                    onClick={() => {
                      setPreset(item.id);
                      setInstruction(item.prompt);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <label>
              研究焦点与编排偏好（可选）
              <textarea
                rows={3}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="例如：按核心技术流派划分一级子方向，每个子方向下再细分 2-4 个具体专题…"
              />
            </label>

            <p className="help">
              每篇论文的精读卡片会自动持久化缓存到本地磁盘，二次重排或新增文献时已读论文将秒级命中缓存。
            </p>
          </>
        ) : (
          progress && (
            <div
              className="roadmap-agent-panel"
              role="status"
              aria-live="polite"
            >
              <div className="roadmap-agent-steps">
                <span
                  className={
                    progress.phase === "reading" ? "active" : "completed"
                  }
                >
                  1. 子 Agent 精读 ({progress.done}/{progress.total})
                </span>
                <span
                  className={
                    progress.phase === "architect"
                      ? "active"
                      : progress.phase === "assigning"
                        ? "completed"
                        : ""
                  }
                >
                  2. 设计两级子方向
                </span>
                <span
                  className={progress.phase === "assigning" ? "active" : ""}
                >
                  3. 全量归类连线 ({progress.batchDone}/{progress.batchTotal})
                </span>
              </div>

              <div className="roadmap-agent-bar-head">
                <span>
                  <LoaderCircle className="spin" size={14} />
                  {progress.phase === "reading"
                    ? `子 Agent 并发精读中（${progress.done} / ${progress.total} 篇）`
                    : progress.message}
                </span>
                <strong>{overallPct}%</strong>
              </div>
              <div className="roadmap-progress-track">
                <div
                  className="roadmap-progress-fill"
                  style={{ width: `${Math.max(4, overallPct)}%` }}
                />
              </div>
              <div className="roadmap-agent-meta">
                <span>PDF 实读 {progress.readPdfCount} 篇</span>
                <span>命中缓存 {progress.cached} 篇</span>
                <span>并发子 Agent {progress.concurrency} 路</span>
              </div>

              {progress.recent.length > 0 && (
                <ul className="roadmap-agent-feed">
                  {progress.recent.map((item) => (
                    <li key={item.paperId}>
                      <CheckCircle2 size={13} />
                      <span className="feed-title">{item.headline}</span>
                      <span className="feed-family">{item.methodFamily}</span>
                      <small>
                        {item.fromCache
                          ? "缓存"
                          : item.readPdf
                            ? "已读 PDF"
                            : "元数据"}
                      </small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )
        )}

        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}

        <div className="dialog-actions roadmap-gen-actions">
          {busy ? (
            <button
              type="button"
              className="quiet-btn"
              onClick={() => {
                stopActiveJob();
                setBusy(false);
                setProgress(null);
              }}
            >
              取消规划
            </button>
          ) : (
            <>
              <button
                type="button"
                className="quiet-btn"
                disabled={!papers.length}
                onClick={generateOffline}
              >
                本地快速编排
              </button>
              <button
                type="button"
                className="primary"
                disabled={!papers.length}
                onClick={() => void generateWithAI()}
              >
                <Sparkles size={15} />
                {source.configured
                  ? `多 Agent 精读全量 (${papers.length} 篇)`
                  : `AI 规划全量 (${papers.length} 篇)`}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

type SvgEdgeGeom = {
  key: string;
  d: string;
  mx: number;
  my: number;
  edge: HierarchyEdge;
};

/**
 * Clean, airy tiered node graph for Macro Sub-fields (Level 0) and Meso Sub-topics (Level 1).
 * SVG connectors are strictly drawn BEHIND the cards (z-index: 1 vs cards z-index: 2)
 * and routed cleanly between card borders across wide gutters — never slicing across card text.
 */
function HierarchyNodeGraph({
  edges,
  hoveredId,
  canvasKey,
  nodeIds,
  renderCard,
}: {
  edges: HierarchyEdge[];
  hoveredId: string;
  canvasKey: string;
  nodeIds: string[];
  renderCard: (
    id: string,
    dimmed: boolean,
    connected: boolean,
  ) => React.ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [paths, setPaths] = useState<SvgEdgeGeom[]>([]);

  const related = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const e of edges) {
      if (e.from === hoveredId) set.add(e.to);
      if (e.to === hoveredId) set.add(e.from);
    }
    return set;
  }, [hoveredId, edges]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    function measure() {
      const container = hostRef.current;
      if (!container) return;
      const box = container.getBoundingClientRect();
      const w = container.scrollWidth;
      const h = container.scrollHeight;
      setSize({ w, h });

      const elById = new Map<string, HTMLElement>();
      container
        .querySelectorAll<HTMLElement>("[data-rm-node-id]")
        .forEach((el) => {
          const nid = el.dataset.rmNodeId;
          if (nid) elById.set(nid, el);
        });

      const next: SvgEdgeGeom[] = [];
      for (const edge of edges) {
        const aEl = elById.get(edge.from);
        const bEl = elById.get(edge.to);
        if (!aEl || !bEl) continue;
        const a = aEl.getBoundingClientRect();
        const b = bEl.getBoundingClientRect();

        const ax0 = a.left - box.left;
        const ax1 = a.right - box.left;
        const axc = (ax0 + ax1) / 2;
        const ay0 = a.top - box.top;
        const ay1 = a.bottom - box.top;
        const ayc = (ay0 + ay1) / 2;

        const bx0 = b.left - box.left;
        const bx1 = b.right - box.left;
        const bxc = (bx0 + bx1) / 2;
        const by0 = b.top - box.top;
        const by1 = b.bottom - box.top;
        const byc = (by0 + by1) / 2;

        const sameRow =
          Math.abs(ayc - byc) < Math.min(a.height, b.height) * 0.55;
        let d: string;
        let mx: number;
        let my: number;

        if (sameRow && bx0 >= ax1 - 4) {
          // Left -> Right across clean horizontal gutter
          const dx = Math.max(24, (bx0 - ax1) * 0.5);
          d = `M ${ax1} ${ayc} C ${ax1 + dx} ${ayc}, ${bx0 - dx} ${byc}, ${bx0 - 5} ${byc}`;
          mx = (ax1 + bx0) / 2;
          my = (ayc + byc) / 2;
        } else if (sameRow && ax0 >= bx1 - 4) {
          // Right -> Left across clean horizontal gutter
          const dx = Math.max(24, (ax0 - bx1) * 0.5);
          d = `M ${ax0} ${ayc} C ${ax0 - dx} ${ayc}, ${bx1 + dx} ${byc}, ${bx1 + 5} ${byc}`;
          mx = (ax0 + bx1) / 2;
          my = (ayc + byc) / 2;
        } else if (by0 >= ay1 - 4) {
          // Top row -> Bottom row across clean vertical gutter
          const dy = Math.max(26, (by0 - ay1) * 0.55);
          d = `M ${axc} ${ay1} C ${axc} ${ay1 + dy}, ${bxc} ${by0 - dy}, ${bxc} ${by0 - 5}`;
          mx = (axc + bxc) / 2;
          my = (ay1 + by0) / 2;
        } else {
          // Bottom row -> Top row gentle return curve
          const dy = Math.max(26, (ay0 - by1) * 0.55);
          d = `M ${axc} ${ay0} C ${axc} ${ay0 - dy}, ${bxc} ${by1 + dy}, ${bxc} ${by1 + 5}`;
          mx = (axc + bxc) / 2;
          my = (ay0 + by1) / 2;
        }
        next.push({ key: `${edge.from}->${edge.to}`, d, mx, my, edge });
      }
      setPaths(next);
    }

    measure();
    const frame = requestAnimationFrame(measure);
    const ro = new ResizeObserver(() => measure());
    ro.observe(host);
    host
      .querySelectorAll<HTMLElement>("[data-rm-node-id]")
      .forEach((el) => ro.observe(el));
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [edges, canvasKey, nodeIds.length]);

  const colCount =
    nodeIds.length <= 2 ? nodeIds.length : nodeIds.length === 4 ? 2 : 3;

  return (
    <div className="rm-map-canvas" ref={hostRef}>
      {size.w > 0 && paths.length > 0 && (
        <svg
          className="rm-map-svg"
          width={size.w}
          height={size.h}
          aria-hidden="true"
        >
          <defs>
            {(["prerequisite", "extends", "compares", "applies"] as const).map(
              (rel) => (
                <marker
                  key={rel}
                  id={`rm-harrow-${rel}`}
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path
                    d="M 1 1.5 L 8.5 5 L 1 8.5 z"
                    className={`rm-arrow-fill rel-${rel}`}
                  />
                </marker>
              ),
            )}
          </defs>
          {paths.map(({ key, d, mx, my, edge }) => {
            const emphasized =
              !!hoveredId && (edge.from === hoveredId || edge.to === hoveredId);
            const dimmed = !!hoveredId && !emphasized;
            return (
              <g
                key={key}
                className={
                  `rm-edge rel-${edge.relation} ` +
                  (emphasized ? "emphasized" : dimmed ? "dimmed" : "")
                }
              >
                <path d={d} markerEnd={`url(#rm-harrow-${edge.relation})`} />
                {emphasized && edge.label && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <rect
                      x={-Math.max(36, edge.label.length * 6.5)}
                      y={-11}
                      width={Math.max(72, edge.label.length * 13)}
                      height={22}
                      rx={11}
                      className="rm-edge-pill"
                    />
                    <text
                      textAnchor="middle"
                      dy="0.35em"
                      className="rm-edge-text"
                    >
                      {edge.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      )}

      <div
        className="rm-map-grid"
        style={
          {
            "--map-cols": colCount,
          } as React.CSSProperties
        }
      >
        {nodeIds.map((id) => {
          const dimmed = !!related && !related.has(id);
          const connected = !!related && related.has(id) && hoveredId !== id;
          return renderCard(id, dimmed, connected);
        })}
      </div>
    </div>
  );
}

export default function RoadmapView({
  roadmap: rawRoadmap,
  papers,
  titles,
  visits,
  stars,
  focusPaperId,
  initialFolderPath,
  onClearFocus,
  onOpenPaper,
  onOpenFolder,
  onChangeDraft,
  onApprove,
  onDiscardDraft,
  onRestoreFolders,
  onDeleteRoadmap,
  onOpenGenerator,
  onBackToTable,
  notify,
}: {
  roadmap: FolderRoadmap;
  papers: Paper[];
  titles: Record<string, string>;
  visits: Record<string, { page: number; time: number }>;
  stars: string[];
  focusPaperId?: string;
  initialFolderPath?: string;
  onClearFocus?: () => void;
  onOpenPaper: (p: Paper) => void;
  onOpenFolder: (folder: string) => void;
  onChangeDraft: (next: FolderRoadmap) => void;
  onApprove: (next: FolderRoadmap) => void;
  onDiscardDraft: () => void;
  onRestoreFolders: () => void;
  onDeleteRoadmap: () => void;
  onOpenGenerator: () => void;
  onBackToTable: () => void;
  notify: (msg: string) => void;
}) {
  // Always ensure legacy saved roadmaps have synthesized clusters & hierarchy edges
  const roadmap = useMemo(
    () =>
      rawRoadmap.clusters?.length && rawRoadmap.stageEdges?.length
        ? rawRoadmap
        : reindexRoadmap(rawRoadmap),
    [rawRoadmap],
  );

  const stages = useMemo(() => orderedStages(roadmap), [roadmap]);
  const allClusters = useMemo(() => orderedClusters(roadmap), [roadmap]);
  const allNodes = useMemo(() => orderedNodes(roadmap), [roadmap]);
  const paperMap = useMemo(
    () => new Map(papers.map((p) => [p.id, p])),
    [papers],
  );
  const stageById = useMemo(
    () => new Map(stages.map((s) => [s.id, s])),
    [stages],
  );
  const clusterById = useMemo(
    () => new Map(allClusters.map((c) => [c.id, c])),
    [allClusters],
  );
  const nodeByPaperId = useMemo(
    () => new Map(allNodes.map((n) => [n.paperId, n])),
    [allNodes],
  );

  // Determine initial drill-down level if user entered from a specific paper badge or subfolder
  const computeInitialFocus = () => {
    if (focusPaperId) {
      const n = nodeByPaperId.get(focusPaperId);
      if (n) return { stageId: n.stageId, clusterId: n.clusterId || "" };
    }
    if (initialFolderPath && initialFolderPath !== roadmap.folder) {
      for (const s of stages) {
        const sp = stageFolderPath(roadmap.folder, s);
        if (initialFolderPath === sp) {
          return { stageId: s.id, clusterId: "" };
        }
        for (const c of allClusters.filter((x) => x.stageId === s.id)) {
          if (initialFolderPath === clusterFolderPath(roadmap.folder, s, c)) {
            return { stageId: s.id, clusterId: c.id };
          }
        }
      }
    }
    return { stageId: "", clusterId: "" };
  };

  const [viewMode, setViewMode] = useState<"map" | "outline">("map");
  const [selectedStageId, setSelectedStageId] = useState(
    () => computeInitialFocus().stageId,
  );
  const [selectedClusterId, setSelectedClusterId] = useState(
    () => computeInitialFocus().clusterId,
  );
  const [filter, setFilter] = useState<"all" | "must" | "unread">("all");
  const [rmQuery, setRmQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [editingPaperId, setEditingPaperId] = useState("");
  const [showDiff, setShowDiff] = useState(false);
  const [showAllDiff, setShowAllDiff] = useState(false);
  const [hoveredMacroId, setHoveredMacroId] = useState("");
  const [hoveredClusterId, setHoveredClusterId] = useState("");
  const [collapsedTree, setCollapsedTree] = useState<Record<string, boolean>>(
    {},
  );
  const [highlightPaperId, setHighlightPaperId] = useState(focusPaperId || "");

  const paperRowRefs = useRef(new Map<string, HTMLElement>());

  const isDraft = roadmap.status === "draft";
  const activeStage = selectedStageId
    ? stageById.get(selectedStageId)
    : undefined;
  const activeCluster =
    selectedClusterId &&
    clusterById.get(selectedClusterId)?.stageId === activeStage?.id
      ? clusterById.get(selectedClusterId)
      : undefined;

  // Scroll to & highlight focused paper when drilling directly to it
  useEffect(() => {
    if (!highlightPaperId) return;
    const frame = requestAnimationFrame(() => {
      const el = paperRowRefs.current.get(highlightPaperId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    const timer = setTimeout(() => {
      setHighlightPaperId("");
      onClearFocus?.();
    }, 2600);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [highlightPaperId, selectedStageId, selectedClusterId, onClearFocus]);

  const unmappedPapers = useMemo(() => {
    const mapped = new Set(roadmap.nodes.map((n) => n.paperId));
    return papers.filter((p) => !mapped.has(p.id));
  }, [papers, roadmap.nodes]);

  const stats = useMemo(() => {
    const valid = allNodes.filter((n) => paperMap.has(n.paperId));
    const readCount = valid.filter((n) => !!visits[n.paperId]).length;
    const mustNodes = valid.filter((n) => n.priority === "must");
    const mustRead = mustNodes.filter((n) => !!visits[n.paperId]).length;
    return {
      total: valid.length,
      read: readCount,
      pct: valid.length ? Math.round((readCount / valid.length) * 100) : 0,
      mustTotal: mustNodes.length,
      mustRead,
    };
  }, [allNodes, paperMap, visits]);

  const nodesByStage = useMemo(() => {
    const map = new Map<string, RoadmapNode[]>();
    for (const s of stages) map.set(s.id, []);
    for (const n of allNodes) {
      if (!paperMap.has(n.paperId)) continue;
      map.get(n.stageId)?.push(n);
    }
    return map;
  }, [stages, allNodes, paperMap]);

  const nodesByCluster = useMemo(() => {
    const map = new Map<string, RoadmapNode[]>();
    for (const c of allClusters) map.set(c.id, []);
    for (const n of allNodes) {
      if (!paperMap.has(n.paperId) || !n.clusterId) continue;
      map.get(n.clusterId)?.push(n);
    }
    return map;
  }, [allClusters, allNodes, paperMap]);

  const clustersByStage = useMemo(() => {
    const map = new Map<string, RoadmapCluster[]>();
    for (const s of stages) map.set(s.id, []);
    for (const c of allClusters) {
      map.get(c.stageId)?.push(c);
    }
    return map;
  }, [stages, allClusters]);

  const plan = useMemo(
    () => computeReorganizationPlan(roadmap, papers),
    [roadmap, papers],
  );

  // Global search results across all papers
  const searchMatches = useMemo(() => {
    const q = rmQuery.trim().toLowerCase();
    if (!q) return null;
    return allNodes.filter((n) => {
      const p = paperMap.get(n.paperId);
      if (!p) return false;
      const st = stageById.get(n.stageId);
      const cl = n.clusterId ? clusterById.get(n.clusterId) : undefined;
      const hay = [
        n.headline,
        n.takeaway,
        n.keyConcepts.join(" "),
        p.title,
        titles[p.id] || p.translatedTitle || "",
        p.authors,
        p.venue,
        p.year,
        st?.title || "",
        cl?.title || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [rmQuery, allNodes, paperMap, stageById, clusterById, titles]);

  function commit(next: FolderRoadmap) {
    onChangeDraft(reindexRoadmap(next));
  }

  function updateStage(stageId: string, patch: Partial<RoadmapStage>) {
    commit({
      ...roadmap,
      stages: roadmap.stages.map((s) =>
        s.id === stageId ? { ...s, ...patch } : s,
      ),
    });
  }

  function updateCluster(clusterId: string, patch: Partial<RoadmapCluster>) {
    commit({
      ...roadmap,
      clusters: (roadmap.clusters ?? []).map((c) =>
        c.id === clusterId ? { ...c, ...patch } : c,
      ),
    });
  }

  function updateNode(paperId: string, patch: Partial<RoadmapNode>) {
    commit({
      ...roadmap,
      nodes: roadmap.nodes.map((n) =>
        n.paperId === paperId ? { ...n, ...patch } : n,
      ),
    });
  }

  function shiftNodeInCluster(paperId: string, delta: -1 | 1) {
    const node = nodeByPaperId.get(paperId);
    if (!node || !node.clusterId) return;
    const siblings = nodesByCluster.get(node.clusterId) ?? [];
    const idx = siblings.findIndex((n) => n.paperId === paperId);
    const swapIdx = idx + delta;
    if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return;
    const other = siblings[swapIdx];
    commit({
      ...roadmap,
      nodes: roadmap.nodes.map((n) => {
        if (n.paperId === node.paperId) return { ...n, order: other.order };
        if (n.paperId === other.paperId) return { ...n, order: node.order };
        return n;
      }),
    });
  }

  function addStage() {
    const order = stages.length + 1;
    const sid = `stage-${Date.now().toString(36)}`;
    const title = `新子方向 ${order}`;
    const newStage: RoadmapStage = {
      id: sid,
      order,
      title,
      folderName: `${String(order).padStart(2, "0")} ${title}`,
      summary: "自定义新增的一级研究子方向。",
      accent: (
        ["emerald", "indigo", "sky", "amber", "violet", "rose"] as const
      )[(order - 1) % 6],
    };
    commit({
      ...roadmap,
      stages: [...stages, newStage],
    });
  }

  function removeStage(stageId: string) {
    if (stages.length <= 1) return;
    const remaining = stages.filter((s) => s.id !== stageId);
    const fallback = remaining[0];
    commit({
      ...roadmap,
      stages: remaining,
      clusters: (roadmap.clusters ?? []).filter((c) => c.stageId !== stageId),
      nodes: roadmap.nodes.map((n) =>
        n.stageId === stageId
          ? { ...n, stageId: fallback.id, clusterId: undefined }
          : n,
      ),
    });
    if (selectedStageId === stageId) {
      setSelectedStageId("");
      setSelectedClusterId("");
    }
  }

  function appendUnmappedPapers() {
    if (!unmappedPapers.length || !stages.length) return;
    const lastStage = stages[stages.length - 1];
    const lastStageClusters = clustersByStage.get(lastStage.id) ?? [];
    const targetCluster = lastStageClusters[lastStageClusters.length - 1];
    const added: RoadmapNode[] = unmappedPapers.map((p, idx) => ({
      paperId: p.id,
      stageId: lastStage.id,
      clusterId: targetCluster?.id,
      order: allNodes.length + idx + 1,
      role: "application",
      priority: "optional",
      headline: (titles[p.id] || p.translatedTitle || p.title).slice(0, 36),
      takeaway:
        p.abstract?.trim().slice(0, 120) ||
        `${p.venue || "新增文献"}${p.year ? ` (${p.year})` : ""}，已追加至路线图末尾方向。`,
      keyConcepts: [p.venue, p.year ? String(p.year) : ""].filter(Boolean),
    }));
    commit({
      ...roadmap,
      nodes: [...roadmap.nodes, ...added],
    });
    notify(`已将 ${added.length} 篇新增文献纳入路线图`);
  }

  function copyMarkdown() {
    const md = roadmapToMarkdown(roadmap, papers, titles);
    navigator.clipboard
      .writeText(md)
      .then(() => notify("研究路线图 Markdown 已复制到剪贴板"))
      .catch(() => notify("复制失败，请检查剪贴板权限"));
  }

  function cyclePriority(p: RoadmapPriority): RoadmapPriority {
    return p === "must"
      ? "recommended"
      : p === "recommended"
        ? "optional"
        : "must";
  }

  function jumpToPaper(paperId: string) {
    const target = nodeByPaperId.get(paperId);
    if (!target) return;
    setRmQuery("");
    setViewMode("map");
    setSelectedStageId(target.stageId);
    setSelectedClusterId(target.clusterId || "");
    setHighlightPaperId(paperId);
  }

  function openStage(stageId: string) {
    const stClusters = clustersByStage.get(stageId) ?? [];
    setSelectedStageId(stageId);
    // If a sub-field only has 1 cluster (e.g. small folder), jump straight to its paper reading path!
    if (stClusters.length === 1) {
      setSelectedClusterId(stClusters[0].id);
    } else {
      setSelectedClusterId("");
    }
    setHoveredMacroId("");
    setHoveredClusterId("");
  }

  function openCluster(stageId: string, clusterId: string) {
    setSelectedStageId(stageId);
    setSelectedClusterId(clusterId);
    setHoveredMacroId("");
    setHoveredClusterId("");
  }

  function filterNode(n: RoadmapNode): boolean {
    if (!paperMap.has(n.paperId)) return false;
    if (filter === "must" && n.priority !== "must") return false;
    if (filter === "unread" && visits[n.paperId]) return false;
    return true;
  }

  function renderPaperRow(
    node: RoadmapNode,
    idxInList: number,
    listLen: number,
    showPathBadge = false,
  ) {
    const paper = paperMap.get(node.paperId);
    if (!paper) return null;
    const visit = visits[paper.id];
    const isStarred = stars.includes(paper.id);
    const zhTitle = titles[paper.id] || paper.translatedTitle || "";
    const st = stageById.get(node.stageId);
    const cl = node.clusterId ? clusterById.get(node.clusterId) : undefined;
    const isHighlighted = highlightPaperId === paper.id;
    const isRowEditing = editing && editingPaperId === paper.id;

    const rels = roadmap.edges
      .filter((e) => e.from === paper.id || e.to === paper.id)
      .slice(0, 3);

    return (
      <article
        key={paper.id}
        ref={(el) => {
          if (el) paperRowRefs.current.set(paper.id, el);
          else paperRowRefs.current.delete(paper.id);
        }}
        className={
          "rm-paper-item " +
          `priority-${node.priority} ` +
          (visit ? "is-read " : "") +
          (isHighlighted ? "highlighted " : "")
        }
      >
        <div className="rm-paper-rank">
          <span className="roadmap-node-order">
            #{String(node.order).padStart(2, "0")}
          </span>
          {visit && (
            <span className="rm-read-pill" title={`已读至第 ${visit.page} 页`}>
              <CheckCircle2 size={11} />
              P.{visit.page}
            </span>
          )}
        </div>

        <div className="rm-paper-main">
          <div className="rm-paper-head">
            <button
              type="button"
              className="rm-paper-title-btn"
              onClick={() => onOpenPaper(paper)}
            >
              <strong>{node.headline}</strong>
              {paper.title !== node.headline && (
                <span className="rm-paper-orig">{paper.title}</span>
              )}
            </button>
            <div className="rm-paper-badges">
              <span className={`roadmap-role-tag role-${node.role}`}>
                {ROLE_LABELS[node.role]}
              </span>
              <button
                type="button"
                className={`roadmap-prio-tag prio-${node.priority}`}
                title={
                  editing ? "点击切换优先级" : PRIORITY_LABELS[node.priority]
                }
                onClick={() => {
                  if (!editing) return;
                  updateNode(paper.id, {
                    priority: cyclePriority(node.priority),
                  });
                }}
              >
                {PRIORITY_LABELS[node.priority]}
              </button>
              {paper.year ? (
                <span className="rm-year-chip">
                  {paper.venue ? `${paper.venue} ${paper.year}` : paper.year}
                </span>
              ) : null}
              {isStarred && <Star size={12} className="rm-star" />}
            </div>
          </div>

          {showPathBadge && st && (
            <div className="rm-paper-path">
              <button
                type="button"
                className={`rm-path-chip accent-${st.accent}`}
                onClick={() =>
                  cl ? openCluster(st.id, cl.id) : openStage(st.id)
                }
              >
                {String(st.order).padStart(2, "0")} {st.title}
                {cl ? ` › ${cl.title}` : ""}
              </button>
            </div>
          )}

          {zhTitle && zhTitle !== node.headline && zhTitle !== paper.title && (
            <p className="rm-paper-zh">{zhTitle}</p>
          )}

          <p className="rm-paper-takeaway">{node.takeaway}</p>

          <div className="rm-paper-meta-row">
            {node.keyConcepts.slice(0, 3).map((c) => (
              <span key={c} className="rm-concept-chip">
                {c}
              </span>
            ))}
            {rels.map((e) => {
              const isOut = e.from === paper.id;
              const peerId = isOut ? e.to : e.from;
              const peer = nodeByPaperId.get(peerId);
              if (!peer) return null;
              return (
                <button
                  key={`${e.from}-${e.to}`}
                  type="button"
                  className={`rel-chip rel-${e.relation} clickable`}
                  onClick={() => jumpToPaper(peerId)}
                  title={`定位到关联论文：${peer.headline}`}
                >
                  {isOut ? "→" : "←"} #{String(peer.order).padStart(2, "0")}{" "}
                  {peer.headline.slice(0, 14)} · {e.label}
                </button>
              );
            })}
          </div>

          {isRowEditing && (
            <div className="rm-paper-inline-edit">
              <textarea
                rows={2}
                value={node.takeaway}
                aria-label="编辑核心要点"
                onChange={(e) =>
                  updateNode(paper.id, { takeaway: e.target.value })
                }
              />
              <div className="rm-paper-edit-bar">
                <select
                  aria-label="移动到一级子方向"
                  value={node.stageId}
                  onChange={(e) => {
                    const nextStage = e.target.value;
                    const firstC = (clustersByStage.get(nextStage) ?? [])[0];
                    updateNode(paper.id, {
                      stageId: nextStage,
                      clusterId: firstC?.id,
                    });
                  }}
                >
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {String(s.order).padStart(2, "0")} {s.title}
                    </option>
                  ))}
                </select>
                {(clustersByStage.get(node.stageId) ?? []).length > 1 && (
                  <select
                    aria-label="移动到细分子方向"
                    value={node.clusterId || ""}
                    onChange={(e) =>
                      updateNode(paper.id, { clusterId: e.target.value })
                    }
                  >
                    {(clustersByStage.get(node.stageId) ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {String(c.order).padStart(2, "0")} {c.title}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={idxInList === 0}
                  onClick={() => shiftNodeInCluster(paper.id, -1)}
                  aria-label="上移"
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  disabled={idxInList >= listLen - 1}
                  onClick={() => shiftNodeInCluster(paper.id, 1)}
                  aria-label="下移"
                >
                  <ArrowDown size={13} />
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="rm-paper-actions">
          <button
            type="button"
            className="roadmap-read-cta"
            onClick={() => onOpenPaper(paper)}
          >
            <BookOpen size={13} />
            阅读
          </button>
          {editing && (
            <button
              type="button"
              className={"tiny-btn " + (isRowEditing ? "active" : "")}
              title="调整该论文归属或要点"
              onClick={() => setEditingPaperId(isRowEditing ? "" : paper.id)}
            >
              <Edit3 size={13} />
            </button>
          )}
        </div>
      </article>
    );
  }

  return (
    <div className="roadmap-workspace">
      {/* Draft / Edit Approval Gate */}
      {(isDraft || editing) && (
        <div className="roadmap-approval-bar">
          <div className="roadmap-approval-info">
            <span className="roadmap-draft-badge">
              {isDraft ? "待认可草稿" : "编辑模式"}
            </span>
            <div className="roadmap-approval-copy">
              <strong>
                {isDraft
                  ? `审阅「${roadmap.folder}」的层次研究路线图（${stages.length} 个子方向 · ${allClusters.length} 个细分专题 · ${stats.total} 篇）`
                  : `正在调整「${roadmap.folder}」的路线图与目录编排`}
              </strong>
              <p>
                先在下方宏观大点图查看子方向划分，点击任意子方向可逐级下钻检查论文；确认无误后点击认可，即可自动重排文件夹并建立持久对应。
              </p>
            </div>
          </div>

          <div className="roadmap-approval-controls">
            <label className="roadmap-reorg-toggle">
              <input
                type="checkbox"
                checked={roadmap.applyFolders}
                onChange={(e) =>
                  onChangeDraft({ ...roadmap, applyFolders: e.target.checked })
                }
              />
              <span>
                同步重排子文件夹（{plan.newFolders.length} 个目录，移动{" "}
                {plan.changedCount} 篇）
              </span>
            </label>

            {roadmap.applyFolders && allClusters.length > stages.length && (
              <div
                className="rm-depth-toggle"
                role="group"
                aria-label="子文件夹编排层级"
              >
                <button
                  type="button"
                  className={roadmap.folderDepth !== 2 ? "active" : ""}
                  onClick={() => onChangeDraft({ ...roadmap, folderDepth: 1 })}
                >
                  按一级子方向 ({stages.length})
                </button>
                <button
                  type="button"
                  className={roadmap.folderDepth === 2 ? "active" : ""}
                  onClick={() => onChangeDraft({ ...roadmap, folderDepth: 2 })}
                >
                  按二级细分 ({allClusters.length})
                </button>
              </div>
            )}

            <button
              type="button"
              className="roadmap-diff-btn"
              onClick={() => setShowDiff((v) => !v)}
            >
              <FolderSync size={14} />
              {showDiff ? "收起目录预览" : "预览目录结构"}
              <ChevronDown
                size={13}
                style={{
                  transform: showDiff ? "rotate(180deg)" : undefined,
                }}
              />
            </button>

            <div className="roadmap-approval-btns">
              {isDraft ? (
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={onDiscardDraft}
                >
                  放弃草稿
                </button>
              ) : (
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={() => {
                    setEditing(false);
                    setEditingPaperId("");
                  }}
                >
                  完成编辑
                </button>
              )}
              <button
                type="button"
                className="primary"
                onClick={() => {
                  onApprove(roadmap);
                  setEditing(false);
                  setEditingPaperId("");
                }}
              >
                <Check size={15} />
                {isDraft ? "认可并应用路线图" : "保存并应用变更"}
              </button>
            </div>
          </div>

          {showDiff && (
            <div className="roadmap-diff-panel">
              <div className="roadmap-diff-folders">
                <span>目标目录结构（{plan.newFolders.length}）：</span>
                {plan.newFolders.slice(0, 24).map((f) => (
                  <code key={f}>{f.replace(roadmap.folder + " / ", "")}</code>
                ))}
                {plan.newFolders.length > 24 && (
                  <em>等共 {plan.newFolders.length} 个目录</em>
                )}
              </div>
              <ul className="roadmap-diff-list">
                {(showAllDiff ? plan.moves : plan.moves.slice(0, 40)).map(
                  (m) => (
                    <li key={m.paperId} className={m.changed ? "changed" : ""}>
                      <span className="diff-title">{m.title}</span>
                      <span className="diff-arrow">
                        <small>{m.from.split(" / ").pop()}</small>
                        <ArrowRight size={12} />
                        <b>{m.to.replace(roadmap.folder + " / ", "")}</b>
                      </span>
                    </li>
                  ),
                )}
              </ul>
              {plan.moves.length > 40 && (
                <button
                  type="button"
                  className="roadmap-diff-more"
                  onClick={() => setShowAllDiff((v) => !v)}
                >
                  {showAllDiff
                    ? "收起迁移列表"
                    : `展开全部 ${plan.moves.length} 条目录迁移记录`}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Executive Overview Header */}
      <section className="roadmap-hero">
        <div className="roadmap-hero-main">
          <div className="roadmap-hero-eyebrow">
            <span className="roadmap-bound-pill">
              <Compass size={13} />
              {roadmap.status === "approved" ? "已绑定路线图" : "路线图草稿"}
            </span>
            <button
              type="button"
              className="roadmap-folder-chip"
              onClick={() => onOpenFolder(roadmap.folder)}
            >
              <Folder size={13} />
              {roadmap.folder}
            </button>
            <span className="roadmap-stat-pill">
              {stages.length} 个子方向 · {allClusters.length} 个细分专题 ·{" "}
              {stats.total} 篇论文
            </span>
          </div>

          {editing ? (
            <div className="roadmap-hero-edit">
              <input
                className="roadmap-title-input"
                aria-label="路线图标题"
                value={roadmap.title}
                onChange={(e) =>
                  onChangeDraft({ ...roadmap, title: e.target.value })
                }
              />
              <textarea
                className="roadmap-overview-input"
                aria-label="路线图综述"
                rows={2}
                value={roadmap.overview}
                onChange={(e) =>
                  onChangeDraft({ ...roadmap, overview: e.target.value })
                }
              />
            </div>
          ) : (
            <>
              <h1>{roadmap.title}</h1>
              <p className="roadmap-overview">{roadmap.overview}</p>
            </>
          )}

          {roadmap.readingAdvice && (
            <div className="roadmap-advice">
              <Sparkles size={14} />
              <span>{roadmap.readingAdvice}</span>
            </div>
          )}
        </div>

        <div className="roadmap-hero-side">
          <div className="roadmap-progress-card">
            <div className="roadmap-progress-head">
              <span>精读进度</span>
              <strong>{stats.pct}%</strong>
            </div>
            <div className="roadmap-progress-track">
              <div
                className="roadmap-progress-fill"
                style={{ width: `${stats.pct}%` }}
              />
            </div>
            <div className="roadmap-progress-meta">
              <span>
                已读 {stats.read} / {stats.total} 篇
              </span>
              <span>
                必读 {stats.mustRead} / {stats.mustTotal} 篇
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Unmapped New Papers Alert */}
      {unmappedPapers.length > 0 && (
        <div className="roadmap-unmapped-bar">
          <span>
            <Sparkles size={15} />
            检测到该文件夹新增了 <strong>{unmappedPapers.length}</strong>{" "}
            篇尚未纳入路线图的文献
          </span>
          <div className="roadmap-unmapped-actions">
            <button type="button" onClick={appendUnmappedPapers}>
              <Plus size={14} />
              一键追加到末尾方向
            </button>
            <button type="button" onClick={onOpenGenerator}>
              <Sparkles size={14} />多 Agent 重新规划
            </button>
          </div>
        </div>
      )}

      {/* Control Strip */}
      <div className="roadmap-controls">
        <div
          className="roadmap-segmented"
          role="tablist"
          aria-label="路线图浏览模式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "map"}
            className={viewMode === "map" ? "active" : ""}
            onClick={() => setViewMode("map")}
          >
            <MapIcon size={14} />
            层级导图
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "outline"}
            className={viewMode === "outline" ? "active" : ""}
            onClick={() => setViewMode("outline")}
          >
            <FolderTreeIcon size={14} />
            全量目录树
          </button>
        </div>

        <label className="roadmap-search">
          <Search size={13} />
          <input
            value={rmQuery}
            onChange={(e) => setRmQuery(e.target.value)}
            placeholder={`搜索全部 ${stats.total} 篇论文或专题…`}
            aria-label="在路线图中搜索论文"
          />
          {rmQuery && (
            <button
              type="button"
              className="tiny-btn"
              aria-label="清空路线图搜索"
              onClick={() => setRmQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </label>

        <div className="roadmap-toolbar-actions">
          <button
            type="button"
            className={"desk-control " + (editing ? "active" : "")}
            onClick={() => {
              setEditing((v) => !v);
              setEditingPaperId("");
            }}
          >
            <Edit3 size={14} />
            {editing ? "退出编辑" : "微调编排"}
          </button>
          <button
            type="button"
            className="desk-control"
            onClick={onOpenGenerator}
          >
            <Sparkles size={14} />
            重新规划
          </button>
          <button type="button" className="desk-control" onClick={copyMarkdown}>
            <Copy size={14} />
            导出 Markdown
          </button>
          {roadmap.reorganizationBackup && !isDraft && (
            <button
              type="button"
              className="desk-control"
              onClick={onRestoreFolders}
              title="还原认可前该文件夹的原始目录结构"
            >
              <RotateCcw size={14} />
              还原目录
            </button>
          )}
          {!isDraft && (
            <button
              type="button"
              className="desk-control roadmap-danger-btn"
              title="解除此文件夹的路线图绑定"
              onClick={onDeleteRoadmap}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            type="button"
            className="desk-control"
            onClick={onBackToTable}
          >
            <Layers size={14} />
            文献列表
          </button>
        </div>
      </div>

      {/* Global Search Mode */}
      {searchMatches ? (
        <section className="rm-search-results">
          <div className="rm-section-bar">
            <h2>
              搜索「{rmQuery.trim()}」· 共命中 {searchMatches.length} 篇论文
            </h2>
            <button
              type="button"
              className="quiet-btn"
              onClick={() => setRmQuery("")}
            >
              返回层级导图
            </button>
          </div>
          {searchMatches.length ? (
            <div className="rm-paper-list">
              {searchMatches.map((n, i) =>
                renderPaperRow(n, i, searchMatches.length, true),
              )}
            </div>
          ) : (
            <div className="roadmap-lane-empty">
              未找到匹配的论文或专题，请尝试其他关键词。
            </div>
          )}
        </section>
      ) : viewMode === "map" ? (
        /* ==============================================================
           3-LEVEL SEMANTIC-ZOOM INTERACTIVE RESEARCH MAP
           Level 0: Macro Sub-fields Big-Node Map
           Level 1: Meso Sub-topics Big-Node Map inside a Sub-field
           Level 2: Focused Paper Reading Path inside a Sub-topic
           ============================================================== */
        <div className="rm-zoom-container">
          {/* Interactive Breadcrumb & Level Navigation */}
          <nav className="rm-breadcrumb" aria-label="路线图层级导航">
            <div className="rm-crumbs">
              <button
                type="button"
                className={!activeStage ? "current" : ""}
                onClick={() => {
                  setSelectedStageId("");
                  setSelectedClusterId("");
                }}
              >
                <Compass size={13} />
                全景子方向 ({stages.length})
              </button>
              {activeStage && (
                <>
                  <ChevronRight size={13} className="rm-crumb-sep" />
                  <button
                    type="button"
                    className={!activeCluster ? "current" : ""}
                    onClick={() => setSelectedClusterId("")}
                  >
                    {String(activeStage.order).padStart(2, "0")}{" "}
                    {activeStage.title} (
                    {(nodesByStage.get(activeStage.id) ?? []).length})
                  </button>
                </>
              )}
              {activeStage && activeCluster && (
                <>
                  <ChevronRight size={13} className="rm-crumb-sep" />
                  <span className="rm-crumb-leaf">
                    {activeStage.order}.{activeCluster.order}{" "}
                    {activeCluster.title} (
                    {(nodesByCluster.get(activeCluster.id) ?? []).length})
                  </span>
                </>
              )}
            </div>

            {activeStage && !activeCluster && (
              <div className="rm-sibling-pills">
                {stages.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={
                      `accent-${s.accent} ` +
                      (s.id === activeStage.id ? "current" : "")
                    }
                    onClick={() => openStage(s.id)}
                  >
                    {String(s.order).padStart(2, "0")} {s.title}
                  </button>
                ))}
              </div>
            )}

            {activeStage && activeCluster && (
              <div className="rm-sibling-pills">
                {(clustersByStage.get(activeStage.id) ?? []).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={
                      `accent-${activeStage.accent} ` +
                      (c.id === activeCluster.id ? "current" : "")
                    }
                    onClick={() => openCluster(activeStage.id, c.id)}
                  >
                    {activeStage.order}.{c.order} {c.title}
                  </button>
                ))}
              </div>
            )}
          </nav>

          {/* LEVEL 0: MACRO SUB-FIELD BIG-NODE GRAPH */}
          {!activeStage ? (
            <div className="rm-level-macro">
              <div className="rm-level-hint">
                <span>
                  点击任意<strong>子方向大节点</strong>
                  展开其内部细分方向；悬停可查看子方向之间的演进与支撑脉络
                </span>
                {editing && stages.length < 8 && (
                  <button
                    type="button"
                    className="desk-control"
                    onClick={addStage}
                  >
                    <Plus size={13} />
                    新增子方向
                  </button>
                )}
              </div>

              <HierarchyNodeGraph
                edges={roadmap.stageEdges ?? []}
                hoveredId={hoveredMacroId}
                canvasKey={`macro:${stages.map((s) => s.id).join(",")}:${editing}`}
                nodeIds={stages.map((s) => s.id)}
                renderCard={(sid, dimmed, connected) => {
                  const stage = stageById.get(sid);
                  if (!stage) return null;
                  const sNodes = nodesByStage.get(sid) ?? [];
                  const sClusters = clustersByStage.get(sid) ?? [];
                  const mustCount = sNodes.filter(
                    (n) => n.priority === "must",
                  ).length;
                  const readCount = sNodes.filter(
                    (n) => !!visits[n.paperId],
                  ).length;
                  const pct = sNodes.length
                    ? Math.round((readCount / sNodes.length) * 100)
                    : 0;
                  const landmarks = sNodes
                    .filter((n) => n.priority === "must")
                    .slice(0, 2);
                  const previewPapers = landmarks.length
                    ? landmarks
                    : sNodes.slice(0, 2);

                  return (
                    <article
                      key={sid}
                      data-rm-node-id={sid}
                      className={
                        `rm-macro-node accent-${stage.accent} ` +
                        (dimmed ? "dimmed " : "") +
                        (connected ? "connected " : "")
                      }
                      onMouseEnter={() => setHoveredMacroId(sid)}
                      onMouseLeave={() =>
                        setHoveredMacroId((cur) => (cur === sid ? "" : cur))
                      }
                    >
                      <div className="rm-macro-top">
                        <span className="roadmap-stage-num">
                          {String(stage.order).padStart(2, "0")}
                        </span>
                        {editing ? (
                          <input
                            className="roadmap-stage-title-input"
                            value={stage.title}
                            aria-label="编辑子方向名称"
                            onChange={(e) =>
                              updateStage(sid, { title: e.target.value })
                            }
                          />
                        ) : (
                          <button
                            type="button"
                            className="rm-macro-title-btn"
                            onClick={() => openStage(sid)}
                          >
                            <h2>{stage.title}</h2>
                          </button>
                        )}
                        <span className="rm-count-pill">
                          {sNodes.length} 篇
                        </span>
                        {editing && stages.length > 1 && (
                          <button
                            type="button"
                            className="tiny-btn"
                            aria-label="删除子方向"
                            onClick={() => removeStage(sid)}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>

                      {editing ? (
                        <div className="rm-macro-edit-fields">
                          <input
                            className="roadmap-stage-summary-input"
                            value={stage.folderName}
                            aria-label="子文件夹名称"
                            onChange={(e) =>
                              updateStage(sid, { folderName: e.target.value })
                            }
                          />
                          <input
                            className="roadmap-stage-summary-input"
                            value={stage.summary}
                            aria-label="子方向简介"
                            onChange={(e) =>
                              updateStage(sid, { summary: e.target.value })
                            }
                          />
                        </div>
                      ) : (
                        <p className="rm-macro-summary">{stage.summary}</p>
                      )}

                      {/* Interactive Sub-topic Chips Preview */}
                      <div className="rm-macro-clusters">
                        {sClusters.map((c) => {
                          const cCount = (nodesByCluster.get(c.id) ?? [])
                            .length;
                          return (
                            <button
                              key={c.id}
                              type="button"
                              className="rm-subtopic-chip"
                              onClick={() => openCluster(sid, c.id)}
                              title={`直接进入细分专题：${c.title}`}
                            >
                              <span>
                                {stage.order}.{c.order} {c.title}
                              </span>
                              <small>{cCount}</small>
                            </button>
                          );
                        })}
                      </div>

                      {/* Landmark Paper Quick Access */}
                      {previewPapers.length > 0 && (
                        <div className="rm-macro-landmarks">
                          <span className="rm-landmarks-label">代表必读</span>
                          {previewPapers.map((n) => {
                            const p = paperMap.get(n.paperId);
                            if (!p) return null;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className="rm-landmark-link"
                                onClick={() => onOpenPaper(p)}
                                title={`直接打开论文：${p.title}`}
                              >
                                <BookOpen size={11} />
                                <span>{n.headline}</span>
                                {p.year ? <small>{p.year}</small> : null}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="rm-macro-foot">
                        <div className="rm-mini-progress">
                          <div className="rm-mini-track">
                            <div
                              className="rm-mini-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span>
                            已读 {readCount}/{sNodes.length}
                            {mustCount ? ` · 必读 ${mustCount}` : ""}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="rm-drill-btn"
                          onClick={() => openStage(sid)}
                        >
                          {sClusters.length > 1
                            ? `展开 ${sClusters.length} 个细分方向`
                            : "查看论文"}
                          <ArrowRight size={13} />
                        </button>
                      </div>
                    </article>
                  );
                }}
              />
            </div>
          ) : !activeCluster ? (
            /* LEVEL 1: MESO SUB-TOPICS BIG-NODE GRAPH INSIDE SELECTED SUB-FIELD */
            (() => {
              const stageClusters = clustersByStage.get(activeStage.id) ?? [];
              const stageNodes = nodesByStage.get(activeStage.id) ?? [];
              const stageMustNodes = stageNodes
                .filter((n) => n.priority === "must")
                .slice(0, 8);
              const stageClusterEdges = (roadmap.clusterEdges ?? []).filter(
                (e) =>
                  clusterById.get(e.from)?.stageId === activeStage.id &&
                  clusterById.get(e.to)?.stageId === activeStage.id,
              );

              return (
                <div className="rm-level-meso">
                  <header
                    className={`rm-focus-header accent-${activeStage.accent}`}
                  >
                    <div className="rm-focus-left">
                      <button
                        type="button"
                        className="rm-back-btn"
                        onClick={() => setSelectedStageId("")}
                      >
                        <ArrowLeft size={14} />
                        返回全景
                      </button>
                      <div>
                        <div className="rm-focus-eyebrow">
                          <span className="roadmap-stage-num">
                            子方向 {String(activeStage.order).padStart(2, "0")}
                          </span>
                          <span className="rm-count-pill">
                            {stageClusters.length} 个细分方向 ·{" "}
                            {stageNodes.length} 篇论文
                          </span>
                        </div>
                        <h2>{activeStage.title}</h2>
                        <p>{activeStage.summary}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="roadmap-stage-folder"
                      onClick={() =>
                        onOpenFolder(
                          stageFolderPath(roadmap.folder, activeStage),
                        )
                      }
                    >
                      <Folder size={13} />
                      <span>{activeStage.folderName}</span>
                      <ChevronRight size={12} />
                    </button>
                  </header>

                  <div className="rm-level-hint">
                    <span>
                      点击任意<strong>细分子方向</strong>
                      查看该专题下的全部论文精读脉络，或直接点击卡片内的代表论文开读
                    </span>
                  </div>

                  <HierarchyNodeGraph
                    edges={stageClusterEdges}
                    hoveredId={hoveredClusterId}
                    canvasKey={`meso:${activeStage.id}:${stageClusters.map((c) => c.id).join(",")}:${editing}`}
                    nodeIds={stageClusters.map((c) => c.id)}
                    renderCard={(cid, dimmed, connected) => {
                      const cluster = clusterById.get(cid);
                      if (!cluster) return null;
                      const cNodes = nodesByCluster.get(cid) ?? [];
                      const mustCount = cNodes.filter(
                        (n) => n.priority === "must",
                      ).length;
                      const readCount = cNodes.filter(
                        (n) => !!visits[n.paperId],
                      ).length;
                      const pct = cNodes.length
                        ? Math.round((readCount / cNodes.length) * 100)
                        : 0;
                      const preview = cNodes.slice(0, 3);

                      return (
                        <article
                          key={cid}
                          data-rm-node-id={cid}
                          className={
                            `rm-meso-node accent-${activeStage.accent} ` +
                            (dimmed ? "dimmed " : "") +
                            (connected ? "connected " : "")
                          }
                          onMouseEnter={() => setHoveredClusterId(cid)}
                          onMouseLeave={() =>
                            setHoveredClusterId((cur) =>
                              cur === cid ? "" : cur,
                            )
                          }
                        >
                          <div className="rm-macro-top">
                            <span className="roadmap-stage-num">
                              {activeStage.order}.{cluster.order}
                            </span>
                            {editing ? (
                              <input
                                className="roadmap-stage-title-input"
                                value={cluster.title}
                                aria-label="编辑细分子方向名称"
                                onChange={(e) =>
                                  updateCluster(cid, { title: e.target.value })
                                }
                              />
                            ) : (
                              <button
                                type="button"
                                className="rm-macro-title-btn"
                                onClick={() => openCluster(activeStage.id, cid)}
                              >
                                <h3>{cluster.title}</h3>
                              </button>
                            )}
                            <span className="rm-count-pill">
                              {cNodes.length} 篇
                            </span>
                          </div>

                          {editing ? (
                            <input
                              className="roadmap-stage-summary-input"
                              value={cluster.summary}
                              aria-label="编辑细分子方向简介"
                              onChange={(e) =>
                                updateCluster(cid, { summary: e.target.value })
                              }
                            />
                          ) : (
                            <p className="rm-macro-summary">
                              {cluster.summary}
                            </p>
                          )}

                          <div className="rm-meso-papers">
                            {preview.map((n) => {
                              const p = paperMap.get(n.paperId);
                              if (!p) return null;
                              return (
                                <button
                                  key={p.id}
                                  type="button"
                                  className="rm-landmark-link"
                                  onClick={() => onOpenPaper(p)}
                                >
                                  <span className="rm-mini-ord">
                                    #{String(n.order).padStart(2, "0")}
                                  </span>
                                  <span>{n.headline}</span>
                                  {n.priority === "must" && <em>必读</em>}
                                </button>
                              );
                            })}
                          </div>

                          <div className="rm-macro-foot">
                            <div className="rm-mini-progress">
                              <div className="rm-mini-track">
                                <div
                                  className="rm-mini-fill"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span>
                                已读 {readCount}/{cNodes.length}
                                {mustCount ? ` · 必读 ${mustCount}` : ""}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="rm-drill-btn"
                              onClick={() => openCluster(activeStage.id, cid)}
                            >
                              进入专题 ({cNodes.length})
                              <ArrowRight size={13} />
                            </button>
                          </div>
                        </article>
                      );
                    }}
                  />

                  {/* Quick Must-Read Landmarks of this Sub-field */}
                  {stageMustNodes.length > 0 && (
                    <section className="rm-must-strip">
                      <div className="rm-section-bar">
                        <h3>
                          <Sparkles size={14} />「{activeStage.title}
                          」核心必读里程碑（
                          {stageMustNodes.length} 篇）
                        </h3>
                      </div>
                      <div className="rm-paper-list">
                        {stageMustNodes.map((n, i) =>
                          renderPaperRow(n, i, stageMustNodes.length, true),
                        )}
                      </div>
                    </section>
                  )}
                </div>
              );
            })()
          ) : (
            /* LEVEL 2: FOCUSED PAPER READING PATH INSIDE SELECTED SUB-TOPIC */
            (() => {
              const rawClusterNodes =
                nodesByCluster.get(activeCluster.id) ?? [];
              const filteredNodes = rawClusterNodes.filter(filterNode);
              const mustCount = rawClusterNodes.filter(
                (n) => n.priority === "must",
              ).length;
              const unreadCount = rawClusterNodes.filter(
                (n) => !visits[n.paperId],
              ).length;
              const stageClusters = clustersByStage.get(activeStage.id) ?? [];

              return (
                <div className="rm-level-micro">
                  <header
                    className={`rm-focus-header accent-${activeStage.accent}`}
                  >
                    <div className="rm-focus-left">
                      <button
                        type="button"
                        className="rm-back-btn"
                        onClick={() =>
                          stageClusters.length > 1
                            ? setSelectedClusterId("")
                            : setSelectedStageId("")
                        }
                      >
                        <ArrowLeft size={14} />
                        {stageClusters.length > 1
                          ? `返回「${activeStage.title}」`
                          : "返回全景"}
                      </button>
                      <div>
                        <div className="rm-focus-eyebrow">
                          <span className="roadmap-stage-num">
                            {activeStage.order}.{activeCluster.order}
                          </span>
                          <span className="rm-count-pill">
                            {rawClusterNodes.length} 篇论文 · 必读 {mustCount}{" "}
                            篇
                          </span>
                        </div>
                        <h2>{activeCluster.title}</h2>
                        <p>{activeCluster.summary}</p>
                      </div>
                    </div>

                    <div className="rm-micro-header-right">
                      <div className="roadmap-filter-pills">
                        {(
                          [
                            ["all", `全部 (${rawClusterNodes.length})`],
                            ["must", `必读 (${mustCount})`],
                            ["unread", `未读 (${unreadCount})`],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className={filter === id ? "active" : ""}
                            onClick={() => setFilter(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="roadmap-stage-folder"
                        onClick={() =>
                          onOpenFolder(
                            roadmap.folderDepth === 2 &&
                              stageClusters.length > 1
                              ? clusterFolderPath(
                                  roadmap.folder,
                                  activeStage,
                                  activeCluster,
                                )
                              : stageFolderPath(roadmap.folder, activeStage),
                          )
                        }
                      >
                        <Folder size={13} />
                        <span>
                          {roadmap.folderDepth === 2 && stageClusters.length > 1
                            ? activeCluster.folderName
                            : activeStage.folderName}
                        </span>
                      </button>
                    </div>
                  </header>

                  {filteredNodes.length ? (
                    <div className="rm-paper-list">
                      {filteredNodes.map((n, i) =>
                        renderPaperRow(n, i, filteredNodes.length, false),
                      )}
                    </div>
                  ) : (
                    <div className="roadmap-lane-empty">
                      当前筛选条件下该细分专题暂无论文。
                    </div>
                  )}
                </div>
              );
            })()
          )}
        </div>
      ) : (
        /* ==============================================================
           COLLAPSIBLE 3-LEVEL FULL OUTLINE TREE (全量目录树)
           ============================================================== */
        <div className="rm-outline-tree">
          {stages.map((stage) => {
            const sNodes = nodesByStage.get(stage.id) ?? [];
            const sClusters = clustersByStage.get(stage.id) ?? [];
            const isStageCollapsed = !!collapsedTree[`s:${stage.id}`];
            return (
              <section
                key={stage.id}
                className={`rm-tree-stage accent-${stage.accent}`}
              >
                <div className="rm-tree-stage-head">
                  <button
                    type="button"
                    className="rm-tree-toggle"
                    onClick={() =>
                      setCollapsedTree((old) => ({
                        ...old,
                        [`s:${stage.id}`]: !old[`s:${stage.id}`],
                      }))
                    }
                  >
                    <ChevronDown
                      size={15}
                      style={{
                        transform: isStageCollapsed
                          ? "rotate(-90deg)"
                          : undefined,
                      }}
                    />
                    <span className="roadmap-stage-num">
                      {String(stage.order).padStart(2, "0")}
                    </span>
                    <strong>{stage.title}</strong>
                    <span className="rm-count-pill">
                      {sClusters.length} 细分 · {sNodes.length} 篇
                    </span>
                  </button>
                  <button
                    type="button"
                    className="rm-drill-btn subtle"
                    onClick={() => {
                      setViewMode("map");
                      openStage(stage.id);
                    }}
                  >
                    在导图中查看
                    <ArrowRight size={12} />
                  </button>
                </div>

                {!isStageCollapsed && (
                  <div className="rm-tree-clusters">
                    {sClusters.map((c) => {
                      const cNodes = (nodesByCluster.get(c.id) ?? []).filter(
                        filterNode,
                      );
                      const isClusterOpen = !collapsedTree[`c:${c.id}`];
                      return (
                        <div key={c.id} className="rm-tree-cluster">
                          <button
                            type="button"
                            className="rm-tree-cluster-head"
                            onClick={() =>
                              setCollapsedTree((old) => ({
                                ...old,
                                [`c:${c.id}`]: !old[`c:${c.id}`],
                              }))
                            }
                          >
                            <ChevronDown
                              size={13}
                              style={{
                                transform: !isClusterOpen
                                  ? "rotate(-90deg)"
                                  : undefined,
                              }}
                            />
                            <span className="rm-mini-ord">
                              {stage.order}.{c.order}
                            </span>
                            <b>{c.title}</b>
                            <small>{cNodes.length} 篇</small>
                            <span className="rm-tree-csummary">
                              {c.summary}
                            </span>
                          </button>
                          {isClusterOpen && (
                            <div className="rm-paper-list compact">
                              {cNodes.map((n, i) =>
                                renderPaperRow(n, i, cNodes.length, false),
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
