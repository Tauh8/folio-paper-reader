"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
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
  GitBranch,
  Layers,
  ListOrdered,
  LoaderCircle,
  Plus,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { Paper, Source } from "./data";
import { Modal } from "./Dialogs";
import {
  PRIORITY_LABELS,
  RELATION_LABELS,
  ROLE_LABELS,
  buildFallbackRoadmap,
  computeReorganizationPlan,
  normalizeRoadmap,
  orderedNodes,
  orderedStages,
  reindexRoadmap,
  roadmapToMarkdown,
  stageFolderPath,
  type FolderRoadmap,
  type RoadmapEdge,
  type RoadmapNode,
  type RoadmapPriority,
  type RoadmapStage,
} from "./roadmap";

const PRESETS = [
  {
    id: "evolution",
    label: "技术演进脉络",
    prompt:
      "按基础奠基、核心架构突破、系统优化与前沿评测的技术演进顺序划分阶段，突出论文之间的继承与改进关系。",
  },
  {
    id: "taxonomy",
    label: "方法流派分类",
    prompt:
      "按不同技术路线与方法范式划分平行或递进阶段，突出不同流派之间的对比关系与适用边界。",
  },
  {
    id: "onboarding",
    label: "新手精读路径",
    prompt:
      "面向刚进入该领域的研究者，把综述、核心奠基论文排在最前面作为必读，再逐步过渡到高阶改进工作。",
  },
  {
    id: "systems",
    label: "系统与工程落地",
    prompt:
      "重点围绕问题建模、核心算法、系统实现与性能基准来组织阶段，强调工程可落地性与实验对比。",
  },
];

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
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  async function generateWithAI() {
    if (!papers.length) {
      setErr("当前文件夹没有论文。");
      return;
    }
    setBusy(true);
    setErr("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch("/api/reader/roadmap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          folder,
          instruction: instruction.trim(),
          papers: papers.slice(0, 60).map((p) => ({
            id: p.id,
            title: p.title,
            translatedTitle: titles[p.id] || p.translatedTitle || "",
            authors: p.authors,
            venue: p.venue,
            year: p.year,
            abstract: p.abstract || "",
            outline: (p.outline || []).map((o) => o.title).slice(0, 8),
          })),
        }),
      });
      const data = (await res.json()) as {
        roadmap?: unknown;
        error?: string;
      };
      if (!res.ok || !data.roadmap) {
        throw new Error(data.error || "路线图生成失败，请重试。");
      }
      const draft = normalizeRoadmap(
        data.roadmap,
        folder,
        papers,
        titles,
        instruction,
      );
      onGenerated(draft);
      close();
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setErr((e as Error).message || "路线图生成失败，请重试。");
      }
    } finally {
      setBusy(false);
    }
  }

  function generateOffline() {
    const draft = buildFallbackRoadmap(folder, papers, titles, instruction);
    onGenerated(draft);
    close();
  }

  return (
    <Modal
      title={existing ? "重新规划研究路线图" : "生成文件夹研究路线图"}
      onClose={() => {
        if (!busy) close();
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
              共 {papers.length} 篇文献 ·
              将生成可视化研究路线图与建议子文件夹编排，经你确认后再应用。
            </p>
          </div>
        </div>

        <div className="roadmap-presets">
          <span className="roadmap-field-label">编排风格</span>
          <div className="roadmap-preset-grid">
            {PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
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
            disabled={busy}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="例如：按方法流派拆分子文件夹，把综述与必读奠基论文排在第一阶段…"
          />
        </label>

        {papers.length > 60 && (
          <p className="help">
            当前文件夹包含 {papers.length} 篇文献，AI 将优先分析前 60
            篇并把其余论文归入延伸阶段。
          </p>
        )}

        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}

        <div className="dialog-actions roadmap-gen-actions">
          <button
            type="button"
            className="quiet-btn"
            disabled={busy || !papers.length}
            onClick={generateOffline}
          >
            本地快速编排
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !papers.length}
            onClick={() => void generateWithAI()}
          >
            {busy ? (
              <>
                <LoaderCircle className="spin" size={15} />
                正在分析论文脉络…
              </>
            ) : (
              <>
                <Sparkles size={15} />
                {source.configured ? "AI 智能规划" : "AI 生成路线图"}
              </>
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}

type EdgeGeom = {
  key: string;
  d: string;
  mx: number;
  my: number;
  edge: RoadmapEdge;
};

export default function RoadmapView({
  roadmap,
  papers,
  titles,
  visits,
  stars,
  focusPaperId,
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
  const [layoutMode, setLayoutMode] = useState<"graph" | "list">("graph");
  const [filter, setFilter] = useState<"all" | "must" | "unread">("all");
  const [editing, setEditing] = useState(roadmap.status === "draft");
  const [showDiff, setShowDiff] = useState(false);
  const [hoveredId, setHoveredId] = useState<string>("");
  const [edgePaths, setEdgePaths] = useState<EdgeGeom[]>([]);
  const [canvasSize, setCanvasSize] = useState({ w: 0, h: 0 });

  const canvasRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLElement>());

  const isDraft = roadmap.status === "draft";
  const editActive = isDraft || editing;

  const paperMap = useMemo(
    () => new Map(papers.map((p) => [p.id, p])),
    [papers],
  );
  const stages = useMemo(() => orderedStages(roadmap), [roadmap]);
  const allNodes = useMemo(() => orderedNodes(roadmap), [roadmap]);

  const unmappedPapers = useMemo(() => {
    const mapped = new Set(roadmap.nodes.map((n) => n.paperId));
    return papers.filter((p) => !mapped.has(p.id));
  }, [papers, roadmap.nodes]);

  const visibleNodes = useMemo(() => {
    return allNodes.filter((n) => {
      if (!paperMap.has(n.paperId)) return false;
      if (filter === "must" && n.priority !== "must") return false;
      if (filter === "unread" && visits[n.paperId]) return false;
      return true;
    });
  }, [allNodes, paperMap, filter, visits]);

  const visibleNodeSet = useMemo(
    () => new Set(visibleNodes.map((n) => n.paperId)),
    [visibleNodes],
  );

  const visibleEdges = useMemo(
    () =>
      roadmap.edges.filter(
        (e) => visibleNodeSet.has(e.from) && visibleNodeSet.has(e.to),
      ),
    [roadmap.edges, visibleNodeSet],
  );

  const relatedSet = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const e of visibleEdges) {
      if (e.from === hoveredId) set.add(e.to);
      if (e.to === hoveredId) set.add(e.from);
    }
    return set;
  }, [hoveredId, visibleEdges]);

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

  const plan = useMemo(
    () => computeReorganizationPlan(roadmap, papers),
    [roadmap, papers],
  );

  useEffect(() => {
    if (!focusPaperId) return;
    const el = nodeRefs.current.get(focusPaperId);
    if (el) {
      el.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "center",
      });
    }
    const timer = setTimeout(() => onClearFocus?.(), 2400);
    return () => clearTimeout(timer);
  }, [focusPaperId, onClearFocus]);

  // Measure node geometry to draw crisp SVG Bezier connectors between related papers.
  useLayoutEffect(() => {
    if (layoutMode !== "graph") return;
    const host = canvasRef.current;
    if (!host) return;

    function measure() {
      const container = canvasRef.current;
      if (!container) return;
      const hostBox = container.getBoundingClientRect();
      const scrollLeft = container.scrollLeft;
      const scrollTop = container.scrollTop;
      const w = container.scrollWidth;
      const h = container.scrollHeight;
      setCanvasSize({ w, h });

      const next: EdgeGeom[] = [];
      for (const edge of visibleEdges) {
        const aEl = nodeRefs.current.get(edge.from);
        const bEl = nodeRefs.current.get(edge.to);
        if (!aEl || !bEl) continue;
        const a = aEl.getBoundingClientRect();
        const b = bEl.getBoundingClientRect();

        const ax0 = a.left - hostBox.left + scrollLeft;
        const ax1 = a.right - hostBox.left + scrollLeft;
        const ayc = (a.top + a.bottom) / 2 - hostBox.top + scrollTop;
        const ay1 = a.bottom - hostBox.top + scrollTop;

        const bx0 = b.left - hostBox.left + scrollLeft;
        const bx1 = b.right - hostBox.left + scrollLeft;
        const byc = (b.top + b.bottom) / 2 - hostBox.top + scrollTop;
        const by0 = b.top - hostBox.top + scrollTop;

        let d: string;
        let mx: number;
        let my: number;

        if (bx0 > ax1 - 6) {
          // Cross-stage left -> right smooth S-curve
          const dx = Math.max(36, (bx0 - ax1) * 0.48);
          d = `M ${ax1} ${ayc} C ${ax1 + dx} ${ayc}, ${bx0 - dx} ${byc}, ${bx0 - 4} ${byc}`;
          mx = (ax1 + bx0) / 2;
          my = (ayc + byc) / 2;
        } else if (ax0 > bx1 - 6) {
          // Right -> left back-reference curve
          const dx = Math.max(36, (ax0 - bx1) * 0.48);
          d = `M ${ax0} ${ayc} C ${ax0 - dx} ${ayc}, ${bx1 + dx} ${byc}, ${bx1 + 4} ${byc}`;
          mx = (ax0 + bx1) / 2;
          my = (ayc + byc) / 2;
        } else if (by0 >= ay1 - 4) {
          // Same-column top -> bottom clean centered connector
          const xc = (ax0 + ax1) / 2;
          d = `M ${xc} ${ay1 + 1} L ${xc} ${by0 - 4}`;
          mx = xc;
          my = (ay1 + by0) / 2;
        } else {
          // Same-column non-adjacent or upward subtle side arc
          const x = ax1 - 4;
          const arcX = ax1 + 22;
          d = `M ${x} ${ayc} C ${arcX} ${ayc}, ${arcX} ${byc}, ${x + 3} ${byc}`;
          mx = arcX;
          my = (ayc + byc) / 2;
        }
        next.push({ key: `${edge.from}->${edge.to}`, d, mx, my, edge });
      }
      setEdgePaths(next);
    }

    measure();
    const frame = requestAnimationFrame(measure);
    const ro = new ResizeObserver(() => measure());
    ro.observe(host);
    for (const el of nodeRefs.current.values()) ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [layoutMode, visibleEdges, visibleNodes, stages, editActive]);

  function updateRoadmap(mutator: (rm: FolderRoadmap) => FolderRoadmap) {
    onChangeDraft(reindexRoadmap(mutator(roadmap)));
  }

  function updateStage(stageId: string, patch: Partial<RoadmapStage>) {
    updateRoadmap((rm) => ({
      ...rm,
      stages: rm.stages.map((s) => (s.id === stageId ? { ...s, ...patch } : s)),
    }));
  }

  function addStage() {
    const nextOrder = stages.length + 1;
    const prefix = String(nextOrder).padStart(2, "0");
    const accents: RoadmapStage["accent"][] = [
      "emerald",
      "indigo",
      "sky",
      "amber",
      "violet",
      "rose",
    ];
    updateRoadmap((rm) => ({
      ...rm,
      stages: [
        ...rm.stages,
        {
          id: "stage-" + crypto.randomUUID().slice(0, 6),
          order: nextOrder,
          title: `新增阶段 ${nextOrder}`,
          folderName: `${prefix} 新增阶段`,
          summary: "补充该阶段的核心研究主题。",
          accent: accents[(nextOrder - 1) % accents.length],
        },
      ],
    }));
  }

  function removeStage(stageId: string) {
    if (stages.length <= 1) return;
    const fallback = stages.find((s) => s.id !== stageId)!;
    updateRoadmap((rm) => ({
      ...rm,
      stages: rm.stages.filter((s) => s.id !== stageId),
      nodes: rm.nodes.map((n) =>
        n.stageId === stageId ? { ...n, stageId: fallback.id } : n,
      ),
    }));
  }

  function updateNode(paperId: string, patch: Partial<RoadmapNode>) {
    updateRoadmap((rm) => ({
      ...rm,
      nodes: rm.nodes.map((n) =>
        n.paperId === paperId ? { ...n, ...patch } : n,
      ),
    }));
  }

  function shiftNodeInStage(paperId: string, delta: -1 | 1) {
    const node = allNodes.find((n) => n.paperId === paperId);
    if (!node) return;
    const siblings = allNodes.filter((n) => n.stageId === node.stageId);
    const idx = siblings.findIndex((n) => n.paperId === paperId);
    const swapIdx = idx + delta;
    if (swapIdx < 0 || swapIdx >= siblings.length) return;
    const other = siblings[swapIdx];
    updateRoadmap((rm) => ({
      ...rm,
      nodes: rm.nodes.map((n) => {
        if (n.paperId === node.paperId) return { ...n, order: other.order };
        if (n.paperId === other.paperId) return { ...n, order: node.order };
        return n;
      }),
    }));
  }

  function appendUnmappedPapers() {
    if (!unmappedPapers.length || !stages.length) return;
    const targetStage = stages[stages.length - 1];
    const additions: RoadmapNode[] = unmappedPapers.map((p, idx) => ({
      paperId: p.id,
      stageId: targetStage.id,
      order: allNodes.length + idx + 1,
      role: "application",
      priority: "recommended",
      headline: (titles[p.id] || p.translatedTitle || p.title).slice(0, 36),
      takeaway:
        p.abstract?.trim().slice(0, 120) ||
        `${p.venue || "新增文献"}${p.year ? ` (${p.year})` : ""}，已追加至路线图。`,
      keyConcepts: [p.venue || "", p.year ? String(p.year) : ""].filter(
        Boolean,
      ),
    }));
    updateRoadmap((rm) => ({
      ...rm,
      status: "draft",
      nodes: [...rm.nodes, ...additions],
    }));
    setEditing(true);
    notify(`已将 ${additions.length} 篇新增论文加入路线图草稿`);
  }

  function exportMarkdown() {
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

  return (
    <div className="roadmap-workspace">
      {/* Approval & Folder Reorganization Gate */}
      {(isDraft || editing) && (
        <div className="roadmap-approval-bar">
          <div className="roadmap-approval-info">
            <span className="roadmap-draft-badge">
              {isDraft ? "待认可草稿" : "编辑模式"}
            </span>
            <div className="roadmap-approval-copy">
              <strong>
                {isDraft
                  ? `审阅研究路线图并绑定到「${roadmap.folder}」`
                  : `正在调整「${roadmap.folder}」的路线图与目录编排`}
              </strong>
              <p>
                你可以点击任意节点预览论文、调整论文所属阶段或编辑子文件夹名；认可后将自动建立目录与路线图的持久对应。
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
                同步按阶段重排子文件夹（{plan.newFolders.length} 个子目录，移动{" "}
                {plan.changedCount} 篇）
              </span>
            </label>

            <button
              type="button"
              className="roadmap-diff-btn"
              onClick={() => setShowDiff((v) => !v)}
            >
              <FolderSync size={14} />
              {showDiff ? "收起目录变更" : "预览目录变更"}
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
                  onClick={() => setEditing(false)}
                >
                  取消编辑
                </button>
              )}
              <button
                type="button"
                className="primary"
                onClick={() => {
                  onApprove(roadmap);
                  setEditing(false);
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
                <span>目标子文件夹：</span>
                {plan.newFolders.map((f) => (
                  <code key={f}>{f.split(" / ").pop()}</code>
                ))}
              </div>
              <ul className="roadmap-diff-list">
                {plan.moves.map((m) => (
                  <li key={m.paperId} className={m.changed ? "changed" : ""}>
                    <span className="diff-title">{m.title}</span>
                    <span className="diff-arrow">
                      <small>{m.from.split(" / ").pop()}</small>
                      <ArrowRight size={12} />
                      <b>{m.to.split(" / ").pop()}</b>
                    </span>
                  </li>
                ))}
              </ul>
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
              {stages.length} 个阶段 · {stats.total} 篇论文 ·{" "}
              {roadmap.edges.length} 条关联
            </span>
          </div>

          {editActive ? (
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

      {/* Unmapped papers prompt */}
      {unmappedPapers.length > 0 && (
        <div className="roadmap-unmapped-bar">
          <span>
            该文件夹中有 <b>{unmappedPapers.length}</b> 篇新论文尚未编入路线图
          </span>
          <div className="roadmap-unmapped-actions">
            <button type="button" onClick={appendUnmappedPapers}>
              <Plus size={14} />
              一键追加到末尾阶段
            </button>
            <button type="button" onClick={onOpenGenerator}>
              <Sparkles size={14} />
              AI 重新整体规划
            </button>
          </div>
        </div>
      )}

      {/* Control Strip */}
      <div className="roadmap-controls">
        <div
          className="roadmap-segmented"
          role="tablist"
          aria-label="路线图视图模式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === "graph"}
            className={layoutMode === "graph" ? "active" : ""}
            onClick={() => setLayoutMode("graph")}
          >
            <GitBranch size={14} />
            视觉路线图
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === "list"}
            className={layoutMode === "list" ? "active" : ""}
            onClick={() => setLayoutMode("list")}
          >
            <ListOrdered size={14} />
            阅读路径清单
          </button>
        </div>

        <div className="roadmap-filter-pills">
          {(
            [
              ["all", `全部 (${stats.total})`],
              ["must", `仅必读 (${stats.mustTotal})`],
              ["unread", `未读 (${stats.total - stats.read})`],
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

        <div className="roadmap-toolbar-actions">
          {!isDraft && (
            <button
              type="button"
              className={"desk-control " + (editing ? "active" : "")}
              onClick={() => setEditing((v) => !v)}
            >
              <Edit3 size={14} />
              {editing ? "完成调整" : "编辑编排"}
            </button>
          )}
          <button
            type="button"
            className="desk-control"
            onClick={onOpenGenerator}
          >
            <Sparkles size={14} />
            重新规划
          </button>
          <button
            type="button"
            className="desk-control"
            onClick={exportMarkdown}
          >
            <Copy size={14} />
            导出 Markdown
          </button>
          {roadmap.reorganizationBackup && !isDraft && (
            <button
              type="button"
              className="desk-control"
              title="恢复编排前的原始文件夹位置"
              onClick={onRestoreFolders}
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

      {/* Interactive Visual Graph Canvas */}
      {layoutMode === "graph" ? (
        <div className="roadmap-canvas-scroll" ref={canvasRef}>
          {canvasSize.w > 0 && edgePaths.length > 0 && (
            <svg
              className="roadmap-edges-svg"
              width={canvasSize.w}
              height={canvasSize.h}
              aria-hidden="true"
            >
              <defs>
                {(
                  ["prerequisite", "extends", "compares", "applies"] as const
                ).map((rel) => (
                  <marker
                    key={rel}
                    id={`rm-arrow-${rel}`}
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
                ))}
              </defs>
              {edgePaths.map(({ key, d, mx, my, edge }) => {
                const active =
                  !hoveredId ||
                  edge.from === hoveredId ||
                  edge.to === hoveredId;
                const emphasized =
                  hoveredId &&
                  (edge.from === hoveredId || edge.to === hoveredId);
                return (
                  <g
                    key={key}
                    className={
                      `rm-edge rel-${edge.relation} ` +
                      (emphasized ? "emphasized" : active ? "" : "dimmed")
                    }
                  >
                    <path d={d} markerEnd={`url(#rm-arrow-${edge.relation})`} />
                    {emphasized && edge.label && (
                      <g transform={`translate(${mx}, ${my})`}>
                        <rect
                          x={-Math.max(32, edge.label.length * 6.5)}
                          y={-11}
                          width={Math.max(64, edge.label.length * 13)}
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

          <div className="roadmap-lanes">
            {stages.map((stage, stageIdx) => {
              const stageNodes = visibleNodes.filter(
                (n) => n.stageId === stage.id,
              );
              const fullStagePath = stageFolderPath(roadmap.folder, stage);
              return (
                <section
                  key={stage.id}
                  className={`roadmap-lane accent-${stage.accent}`}
                >
                  <header className="roadmap-lane-head">
                    <div className="roadmap-lane-top">
                      <span className="roadmap-stage-num">
                        {String(stage.order).padStart(2, "0")}
                      </span>
                      {editActive ? (
                        <input
                          className="roadmap-stage-title-input"
                          value={stage.title}
                          aria-label={`阶段 ${stage.order} 名称`}
                          onChange={(e) =>
                            updateStage(stage.id, { title: e.target.value })
                          }
                        />
                      ) : (
                        <h2>{stage.title}</h2>
                      )}
                      {editActive && stages.length > 1 && (
                        <button
                          type="button"
                          className="tiny-btn"
                          title="删除空阶段（论文将移至第一阶段）"
                          onClick={() => removeStage(stage.id)}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>

                    {editActive ? (
                      <label className="roadmap-stage-folder-edit">
                        <Folder size={12} />
                        <input
                          value={stage.folderName}
                          aria-label={`阶段 ${stage.order} 子文件夹名`}
                          onChange={(e) =>
                            updateStage(stage.id, {
                              folderName: e.target.value,
                            })
                          }
                        />
                      </label>
                    ) : (
                      <button
                        type="button"
                        className="roadmap-stage-folder"
                        title={`查看子文件夹：${fullStagePath}`}
                        onClick={() => onOpenFolder(fullStagePath)}
                      >
                        <Folder size={12} />
                        <span>{stage.folderName}</span>
                        <ChevronRight size={12} />
                      </button>
                    )}

                    {editActive ? (
                      <textarea
                        className="roadmap-stage-summary-input"
                        rows={2}
                        value={stage.summary}
                        aria-label={`阶段 ${stage.order} 摘要`}
                        onChange={(e) =>
                          updateStage(stage.id, { summary: e.target.value })
                        }
                      />
                    ) : (
                      <p className="roadmap-stage-summary">{stage.summary}</p>
                    )}
                  </header>

                  <div className="roadmap-lane-nodes">
                    {stageNodes.length ? (
                      stageNodes.map((node, nodeIdx) => {
                        const paper = paperMap.get(node.paperId)!;
                        const visit = visits[paper.id];
                        const isStarred = stars.includes(paper.id);
                        const isDimmed =
                          !!relatedSet && !relatedSet.has(paper.id);
                        const isHighlighted =
                          focusPaperId === paper.id || hoveredId === paper.id;
                        const zhTitle =
                          titles[paper.id] || paper.translatedTitle || "";
                        const outgoing = visibleEdges.filter(
                          (e) => e.from === paper.id,
                        );
                        const incoming = visibleEdges.filter(
                          (e) => e.to === paper.id,
                        );

                        return (
                          <article
                            key={paper.id}
                            ref={(el) => {
                              if (el) nodeRefs.current.set(paper.id, el);
                              else nodeRefs.current.delete(paper.id);
                            }}
                            className={
                              "roadmap-node " +
                              `priority-${node.priority} ` +
                              (visit ? "is-read " : "") +
                              (isDimmed ? "dimmed " : "") +
                              (isHighlighted ? "highlighted " : "")
                            }
                            onMouseEnter={() => setHoveredId(paper.id)}
                            onMouseLeave={() =>
                              setHoveredId((cur) =>
                                cur === paper.id ? "" : cur,
                              )
                            }
                          >
                            <div className="roadmap-node-top">
                              <span className="roadmap-node-order">
                                #{String(node.order).padStart(2, "0")}
                              </span>
                              <span
                                className={`roadmap-role-tag role-${node.role}`}
                              >
                                {ROLE_LABELS[node.role]}
                              </span>
                              <button
                                type="button"
                                className={`roadmap-prio-tag prio-${node.priority}`}
                                title={
                                  editActive
                                    ? "点击切换优先级（必读/推荐/拓展）"
                                    : PRIORITY_LABELS[node.priority]
                                }
                                onClick={(e) => {
                                  if (!editActive) return;
                                  e.stopPropagation();
                                  updateNode(paper.id, {
                                    priority: cyclePriority(node.priority),
                                  });
                                }}
                              >
                                {PRIORITY_LABELS[node.priority]}
                              </button>
                              <span className="roadmap-node-status">
                                {isStarred && (
                                  <Star size={12} className="rm-star" />
                                )}
                                {visit ? (
                                  <span
                                    className="rm-read-pill"
                                    title={`已读至第 ${visit.page} 页`}
                                  >
                                    <CheckCircle2 size={12} />
                                    P.{visit.page}
                                  </span>
                                ) : null}
                              </span>
                            </div>

                            <button
                              type="button"
                              className="roadmap-node-open"
                              onClick={() => onOpenPaper(paper)}
                            >
                              <h3>{node.headline}</h3>
                              <p className="roadmap-node-orig">{paper.title}</p>
                              {zhTitle && zhTitle !== node.headline && (
                                <p className="roadmap-node-zh">{zhTitle}</p>
                              )}
                            </button>

                            {editActive ? (
                              <textarea
                                className="roadmap-node-takeaway-input"
                                rows={2}
                                value={node.takeaway}
                                aria-label="节点核心要点"
                                onChange={(e) =>
                                  updateNode(paper.id, {
                                    takeaway: e.target.value,
                                  })
                                }
                              />
                            ) : (
                              <p className="roadmap-node-takeaway">
                                {node.takeaway}
                              </p>
                            )}

                            <div className="roadmap-node-foot">
                              <div className="roadmap-concepts">
                                {paper.year ? (
                                  <span className="rm-year-chip">
                                    {paper.venue
                                      ? `${paper.venue} ${paper.year}`
                                      : paper.year}
                                  </span>
                                ) : null}
                                {node.keyConcepts.slice(0, 2).map((c) => (
                                  <span key={c} className="rm-concept-chip">
                                    {c}
                                  </span>
                                ))}
                              </div>
                              <button
                                type="button"
                                className="roadmap-read-cta"
                                onClick={() => onOpenPaper(paper)}
                              >
                                <BookOpen size={12} />
                                阅读
                              </button>
                            </div>

                            {(incoming.length > 0 || outgoing.length > 0) &&
                              !editActive && (
                                <div className="roadmap-node-links">
                                  {incoming.slice(0, 1).map((e) => {
                                    const src = allNodes.find(
                                      (n) => n.paperId === e.from,
                                    );
                                    return src ? (
                                      <span key={e.from}>
                                        ← #{String(src.order).padStart(2, "0")}{" "}
                                        {e.label}
                                      </span>
                                    ) : null;
                                  })}
                                  {outgoing.slice(0, 1).map((e) => {
                                    const dst = allNodes.find(
                                      (n) => n.paperId === e.to,
                                    );
                                    return dst ? (
                                      <span key={e.to}>
                                        → #{String(dst.order).padStart(2, "0")}{" "}
                                        {e.label}
                                      </span>
                                    ) : null;
                                  })}
                                </div>
                              )}

                            {editActive && (
                              <div className="roadmap-node-editor">
                                <select
                                  aria-label="移动到阶段"
                                  value={node.stageId}
                                  onChange={(e) =>
                                    updateNode(paper.id, {
                                      stageId: e.target.value,
                                    })
                                  }
                                >
                                  {stages.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {String(s.order).padStart(2, "0")}{" "}
                                      {s.title}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={nodeIdx === 0}
                                  aria-label="上移节点"
                                  onClick={() => shiftNodeInStage(paper.id, -1)}
                                >
                                  <ArrowUp size={13} />
                                </button>
                                <button
                                  type="button"
                                  disabled={nodeIdx === stageNodes.length - 1}
                                  aria-label="下移节点"
                                  onClick={() => shiftNodeInStage(paper.id, 1)}
                                >
                                  <ArrowDown size={13} />
                                </button>
                              </div>
                            )}
                          </article>
                        );
                      })
                    ) : (
                      <div className="roadmap-lane-empty">
                        当前筛选下该阶段暂无文献
                      </div>
                    )}
                  </div>

                  {stageIdx < stages.length - 1 && (
                    <span className="roadmap-lane-connector" aria-hidden="true">
                      <ArrowRight size={15} />
                    </span>
                  )}
                </section>
              );
            })}

            {editActive && stages.length < 6 && (
              <button
                type="button"
                className="roadmap-add-lane"
                onClick={addStage}
              >
                <Plus size={18} />
                <span>添加阶段</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        /* Structured Stage-by-Stage Reading Checklist View */
        <div className="roadmap-timeline">
          {stages.map((stage) => {
            const stageNodes = visibleNodes.filter(
              (n) => n.stageId === stage.id,
            );
            const fullStagePath = stageFolderPath(roadmap.folder, stage);
            return (
              <section
                key={stage.id}
                className={`roadmap-tl-stage accent-${stage.accent}`}
              >
                <div className="roadmap-tl-head">
                  <span className="roadmap-stage-num">
                    {String(stage.order).padStart(2, "0")}
                  </span>
                  <div>
                    <h2>{stage.title}</h2>
                    <p>{stage.summary}</p>
                  </div>
                  <button
                    type="button"
                    className="roadmap-stage-folder"
                    onClick={() => onOpenFolder(fullStagePath)}
                  >
                    <Folder size={12} />
                    <span>{stage.folderName}</span>
                  </button>
                </div>
                <ol className="roadmap-tl-items">
                  {stageNodes.map((node) => {
                    const paper = paperMap.get(node.paperId)!;
                    const visit = visits[paper.id];
                    const rels = visibleEdges.filter(
                      (e) => e.from === paper.id || e.to === paper.id,
                    );
                    return (
                      <li key={paper.id} className="roadmap-tl-item">
                        <span className="roadmap-node-order">
                          #{String(node.order).padStart(2, "0")}
                        </span>
                        <div className="roadmap-tl-body">
                          <div className="roadmap-tl-title-row">
                            <button
                              type="button"
                              className="roadmap-tl-link"
                              onClick={() => onOpenPaper(paper)}
                            >
                              <strong>{node.headline}</strong>
                              <span>{paper.title}</span>
                            </button>
                            <span
                              className={`roadmap-role-tag role-${node.role}`}
                            >
                              {ROLE_LABELS[node.role]}
                            </span>
                            <span
                              className={`roadmap-prio-tag prio-${node.priority}`}
                            >
                              {PRIORITY_LABELS[node.priority]}
                            </span>
                            {visit && (
                              <span className="rm-read-pill">
                                <CheckCircle2 size={12} />第 {visit.page} 页
                              </span>
                            )}
                          </div>
                          <p>{node.takeaway}</p>
                          {rels.length > 0 && (
                            <div className="roadmap-tl-rels">
                              {rels.map((e) => {
                                const isOut = e.from === paper.id;
                                const peer = allNodes.find(
                                  (n) => n.paperId === (isOut ? e.to : e.from),
                                );
                                if (!peer) return null;
                                return (
                                  <span
                                    key={`${e.from}-${e.to}`}
                                    className={`rel-chip rel-${e.relation}`}
                                  >
                                    {isOut ? "延伸至" : "承接自"} #
                                    {String(peer.order).padStart(2, "0")}{" "}
                                    {peer.headline}（
                                    {RELATION_LABELS[e.relation]}：{e.label}）
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className="roadmap-read-cta"
                          onClick={() => onOpenPaper(paper)}
                        >
                          <BookOpen size={13} />
                          打开论文
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
