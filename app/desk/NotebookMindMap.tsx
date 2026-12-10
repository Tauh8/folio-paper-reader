"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Minus,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import type {
  FolderRoadmap,
  RoadmapCluster,
  RoadmapNode,
  RoadmapStage,
  StageAccent,
} from "./roadmap";

type SplineLink = {
  key: string;
  d: string;
  accent: StageAccent;
  stageId: string;
  clusterId?: string;
};

const ACCENT_STROKE: Record<StageAccent, string> = {
  emerald: "#0f6b54",
  indigo: "#4f46e5",
  sky: "#0284c7",
  amber: "#b45309",
  violet: "#7c3aed",
  rose: "#be123c",
};

export default function NotebookMindMap({
  roadmap,
  stages,
  clustersByStage,
  nodesByStage,
  nodesByCluster,
  visits,
  totalPapers,
  readPapers,
  expandedStages,
  selectedStageId,
  selectedClusterId,
  editing,
  onToggleStage,
  onToggleAll,
  onSelectStage,
  onSelectCluster,
  onAddStage,
  onRemoveStage,
  onUpdateStage,
  onUpdateCluster,
}: {
  roadmap: FolderRoadmap;
  stages: RoadmapStage[];
  clustersByStage: Map<string, RoadmapCluster[]>;
  nodesByStage: Map<string, RoadmapNode[]>;
  nodesByCluster: Map<string, RoadmapNode[]>;
  visits: Record<string, { page: number; time: number }>;
  totalPapers: number;
  readPapers: number;
  expandedStages: Record<string, boolean>;
  selectedStageId: string;
  selectedClusterId: string;
  editing: boolean;
  onToggleStage: (stageId: string) => void;
  onToggleAll: (expand: boolean) => void;
  onSelectStage: (stageId: string) => void;
  onSelectCluster: (stageId: string, clusterId: string) => void;
  onAddStage: () => void;
  onRemoveStage: (stageId: string) => void;
  onUpdateStage: (stageId: string, patch: Partial<RoadmapStage>) => void;
  onUpdateCluster: (clusterId: string, patch: Partial<RoadmapCluster>) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [rootCollapsed, setRootCollapsed] = useState(false);
  const [hoveredStageId, setHoveredStageId] = useState("");
  const [hoveredClusterId, setHoveredClusterId] = useState("");
  const [sceneSize, setSceneSize] = useState({ w: 0, h: 0 });
  const [links, setLinks] = useState<SplineLink[]>([]);

  // Drag-to-pan state on empty canvas background
  const dragRef = useRef<{
    active: boolean;
    x: number;
    y: number;
    sl: number;
    st: number;
  }>({ active: false, x: 0, y: 0, sl: 0, st: 0 });

  const anyStageExpanded = stages.some((s) => !!expandedStages[s.id]);
  const expandedKey = stages
    .map((s) => `${s.id}:${expandedStages[s.id] ? 1 : 0}`)
    .join("|");

  // Measure node anchor points strictly inside the unscaled tree scene to draw exact NotebookLM fan-out splines
  useLayoutEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    function measure() {
      const container = sceneRef.current;
      if (!container) return;
      const box = container.getBoundingClientRect();
      const scale = zoom || 1;
      const w = container.scrollWidth;
      const h = container.scrollHeight;
      setSceneSize({ w, h });

      const next: SplineLink[] = [];
      const rootAnchor = container.querySelector<HTMLElement>(
        '[data-nlm-anchor="root"]',
      );

      if (rootAnchor && !rootCollapsed) {
        const rb = rootAnchor.getBoundingClientRect();
        const x0 = (rb.right - box.left) / scale;
        const y0 = ((rb.top + rb.bottom) / 2 - box.top) / scale;

        for (const stage of stages) {
          const sCard = container.querySelector<HTMLElement>(
            `[data-nlm-stage="${stage.id}"]`,
          );
          if (!sCard) continue;
          const sb = sCard.getBoundingClientRect();
          const x1 = (sb.left - box.left) / scale;
          const y1 = ((sb.top + sb.bottom) / 2 - box.top) / scale;
          const cx = x0 + (x1 - x0) * 0.54;
          next.push({
            key: `root->${stage.id}`,
            d: `M ${x0} ${y0} C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`,
            accent: stage.accent,
            stageId: stage.id,
          });

          if (expandedStages[stage.id]) {
            const sAnchor = container.querySelector<HTMLElement>(
              `[data-nlm-stage-anchor="${stage.id}"]`,
            );
            if (!sAnchor) continue;
            const sab = sAnchor.getBoundingClientRect();
            const sx0 = (sab.right - box.left) / scale;
            const sy0 = ((sab.top + sab.bottom) / 2 - box.top) / scale;
            const stageClusters = clustersByStage.get(stage.id) ?? [];

            for (const c of stageClusters) {
              const cCard = container.querySelector<HTMLElement>(
                `[data-nlm-cluster="${c.id}"]`,
              );
              if (!cCard) continue;
              const cb = cCard.getBoundingClientRect();
              const cx1 = (cb.left - box.left) / scale;
              const cy1 = ((cb.top + cb.bottom) / 2 - box.top) / scale;
              const ccx = sx0 + (cx1 - sx0) * 0.54;
              next.push({
                key: `${stage.id}->${c.id}`,
                d: `M ${sx0} ${sy0} C ${ccx} ${sy0}, ${ccx} ${cy1}, ${cx1} ${cy1}`,
                accent: stage.accent,
                stageId: stage.id,
                clusterId: c.id,
              });
            }
          }
        }
      }

      setLinks(next);
    }

    measure();
    const frame = requestAnimationFrame(measure);
    const ro = new ResizeObserver(() => measure());
    ro.observe(scene);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [
    stages,
    clustersByStage,
    expandedStages,
    expandedKey,
    rootCollapsed,
    zoom,
    editing,
  ]);

  // Gently center the newly selected stage/cluster card strictly inside the canvas viewport (never jerking page scroll)
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const selector = selectedClusterId
      ? `[data-nlm-cluster="${selectedClusterId}"]`
      : selectedStageId
        ? `[data-nlm-stage="${selectedStageId}"]`
        : "";
    if (!selector) return;
    const target = vp.querySelector<HTMLElement>(selector);
    if (!target) return;
    const vpRect = vp.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const targetLeft =
      vp.scrollLeft +
      (tRect.left - vpRect.left) -
      (vpRect.width - tRect.width) / 2;
    const targetTop =
      vp.scrollTop +
      (tRect.top - vpRect.top) -
      (vpRect.height - tRect.height) / 2;
    vp.scrollTo({
      left: Math.max(0, targetLeft),
      top: Math.max(0, targetTop),
      behavior: "smooth",
    });
  }, [selectedStageId, selectedClusterId]);

  const activeHoverStage = hoveredStageId || selectedStageId;
  const activeHoverCluster = hoveredClusterId || selectedClusterId;
  const rootPct = totalPapers
    ? Math.round((readPapers / totalPapers) * 100)
    : 0;
  const folderTitle = roadmap.folder.split(" / ").pop() || roadmap.folder;

  function onPointerDownCanvas(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("button, input, article")) return;
    const vp = viewportRef.current;
    if (!vp) return;
    dragRef.current = {
      active: true,
      x: e.clientX,
      y: e.clientY,
      sl: vp.scrollLeft,
      st: vp.scrollTop,
    };
    vp.setPointerCapture(e.pointerId);
  }

  function onPointerMoveCanvas(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    const vp = viewportRef.current;
    if (!vp) return;
    vp.scrollLeft = dragRef.current.sl - (e.clientX - dragRef.current.x);
    vp.scrollTop = dragRef.current.st - (e.clientY - dragRef.current.y);
  }

  function onPointerUpCanvas(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    viewportRef.current?.releasePointerCapture(e.pointerId);
  }

  return (
    <div className="nlm-canvas-frame">
      <div
        className="nlm-viewport"
        ref={viewportRef}
        onPointerDown={onPointerDownCanvas}
        onPointerMove={onPointerMoveCanvas}
        onPointerUp={onPointerUpCanvas}
      >
        <div
          className="nlm-scale-box"
          style={
            sceneSize.w > 0
              ? {
                  width: Math.ceil(sceneSize.w * zoom),
                  height: Math.ceil(sceneSize.h * zoom),
                }
              : undefined
          }
        >
          <div
            className="nlm-tree-scene"
            ref={sceneRef}
            style={{ transform: `scale(${zoom})` }}
          >
            {/* Silky NotebookLM Cubic Bézier Splines (strictly behind cards) */}
            {sceneSize.w > 0 && links.length > 0 && (
              <svg
                className="nlm-svg"
                width={sceneSize.w}
                height={sceneSize.h}
                aria-hidden="true"
              >
                {links.map((link) => {
                  const isStageActive = activeHoverStage === link.stageId;
                  const isClusterActive =
                    link.clusterId && activeHoverCluster === link.clusterId;
                  const isPathHot = link.clusterId
                    ? isClusterActive || (isStageActive && !activeHoverCluster)
                    : isStageActive;
                  const isDimmed =
                    !!(hoveredStageId || hoveredClusterId) && !isPathHot;
                  return (
                    <path
                      key={link.key}
                      d={link.d}
                      className={
                        "nlm-spline " +
                        (isPathHot ? "active " : "") +
                        (isDimmed ? "dimmed " : "")
                      }
                      style={
                        isPathHot
                          ? { stroke: ACCENT_STROKE[link.accent] }
                          : undefined
                      }
                    />
                  );
                })}
              </svg>
            )}

            {/* Column 0: Apple Minimalist Root Anchor Card */}
            <div className="nlm-root-col">
              <div className="nlm-node-anchor-wrap">
                <article className="nlm-card nlm-root-card">
                  <div className="nlm-root-badge">
                    <Compass size={14} />
                    <span>研究全景</span>
                  </div>
                  <h2>{folderTitle}</h2>
                  <p className="nlm-card-meta">
                    {totalPapers} 篇文献 · {stages.length} 个子方向
                  </p>
                  <div className="nlm-hairline-bar">
                    <div style={{ width: `${rootPct}%` }} />
                  </div>
                </article>
                <button
                  type="button"
                  data-nlm-anchor="root"
                  className="nlm-chevron-btn"
                  aria-label={
                    rootCollapsed ? "展开全部子方向" : "收起全部子方向"
                  }
                  onClick={() => setRootCollapsed((v) => !v)}
                >
                  {rootCollapsed ? (
                    <ChevronRight size={14} className="nlm-chev-right" />
                  ) : (
                    <ChevronLeft size={14} className="nlm-chev-left" />
                  )}
                </button>
              </div>
            </div>

            {/* Columns 1 & 2: Level-1 Sub-fields + Progressive Level-2 Sub-topics */}
            {!rootCollapsed && (
              <div className="nlm-branches-col">
                {stages.map((stage) => {
                  const sNodes = nodesByStage.get(stage.id) ?? [];
                  const sClusters = clustersByStage.get(stage.id) ?? [];
                  const readCount = sNodes.filter(
                    (n) => !!visits[n.paperId],
                  ).length;
                  const pct = sNodes.length
                    ? Math.round((readCount / sNodes.length) * 100)
                    : 0;
                  const isExpanded = !!expandedStages[stage.id];
                  const isSelected =
                    selectedStageId === stage.id && !selectedClusterId;
                  const isBranchSelected = selectedStageId === stage.id;
                  const hasChildren = sClusters.length > 0;
                  const isDimmed =
                    !!hoveredStageId && hoveredStageId !== stage.id;

                  return (
                    <div key={stage.id} className="nlm-branch-row">
                      <div className="nlm-node-anchor-wrap">
                        <article
                          data-nlm-stage={stage.id}
                          className={
                            `nlm-card nlm-stage-card accent-${stage.accent} ` +
                            (isSelected ? "selected " : "") +
                            (isBranchSelected ? "branch-active " : "") +
                            (isDimmed ? "dimmed " : "")
                          }
                          onMouseEnter={() => setHoveredStageId(stage.id)}
                          onMouseLeave={() =>
                            setHoveredStageId((cur) =>
                              cur === stage.id ? "" : cur,
                            )
                          }
                          onClick={() => onSelectStage(stage.id)}
                        >
                          <div className="nlm-card-top">
                            <span className="nlm-num-pill">
                              {String(stage.order).padStart(2, "0")}
                            </span>
                            <span className="nlm-count-text">
                              {sNodes.length} 篇
                              {sClusters.length > 1
                                ? ` · ${sClusters.length} 专题`
                                : ""}
                            </span>
                            {editing && stages.length > 1 && (
                              <button
                                type="button"
                                className="tiny-btn nlm-del-btn"
                                aria-label="删除子方向"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRemoveStage(stage.id);
                                }}
                              >
                                <X size={12} />
                              </button>
                            )}
                          </div>

                          {editing ? (
                            <div
                              className="nlm-inline-inputs"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                value={stage.title}
                                aria-label="编辑子方向名称"
                                onChange={(e) =>
                                  onUpdateStage(stage.id, {
                                    title: e.target.value,
                                  })
                                }
                              />
                              <input
                                value={stage.summary}
                                aria-label="编辑子方向简介"
                                onChange={(e) =>
                                  onUpdateStage(stage.id, {
                                    summary: e.target.value,
                                  })
                                }
                              />
                            </div>
                          ) : (
                            <>
                              <h3>{stage.title}</h3>
                              <p className="nlm-card-desc">{stage.summary}</p>
                            </>
                          )}

                          <div className="nlm-hairline-bar">
                            <div style={{ width: `${pct}%` }} />
                          </div>
                        </article>

                        {hasChildren && (
                          <button
                            type="button"
                            data-nlm-stage-anchor={stage.id}
                            className={
                              `nlm-chevron-btn accent-${stage.accent} ` +
                              (isExpanded ? "open" : "")
                            }
                            aria-label={
                              isExpanded
                                ? `收起「${stage.title}」的细分专题`
                                : `展开「${stage.title}」的 ${sClusters.length} 个细分专题`
                            }
                            title={
                              isExpanded
                                ? "收起细分专题"
                                : `展开 ${sClusters.length} 个细分专题`
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleStage(stage.id);
                            }}
                          >
                            {isExpanded ? (
                              <ChevronLeft
                                size={14}
                                className="nlm-chev-left"
                              />
                            ) : (
                              <ChevronRight
                                size={14}
                                className="nlm-chev-right"
                              />
                            )}
                          </button>
                        )}
                      </div>

                      {/* Column 2: Level-2 Sub-topic Apple Minimalist Cards */}
                      {isExpanded && hasChildren && (
                        <div className="nlm-children-col">
                          {sClusters.map((c) => {
                            const cNodes = nodesByCluster.get(c.id) ?? [];
                            const cRead = cNodes.filter(
                              (n) => !!visits[n.paperId],
                            ).length;
                            const cMust = cNodes.filter(
                              (n) => n.priority === "must",
                            ).length;
                            const cPct = cNodes.length
                              ? Math.round((cRead / cNodes.length) * 100)
                              : 0;
                            const isCSelected = selectedClusterId === c.id;
                            const isCDimmed =
                              !!hoveredClusterId && hoveredClusterId !== c.id;

                            return (
                              <article
                                key={c.id}
                                data-nlm-cluster={c.id}
                                className={
                                  `nlm-card nlm-cluster-card accent-${stage.accent} ` +
                                  (isCSelected ? "selected " : "") +
                                  (isCDimmed ? "dimmed " : "")
                                }
                                onMouseEnter={() => {
                                  setHoveredStageId(stage.id);
                                  setHoveredClusterId(c.id);
                                }}
                                onMouseLeave={() => {
                                  setHoveredStageId((cur) =>
                                    cur === stage.id ? "" : cur,
                                  );
                                  setHoveredClusterId((cur) =>
                                    cur === c.id ? "" : cur,
                                  );
                                }}
                                onClick={() => onSelectCluster(stage.id, c.id)}
                              >
                                <div className="nlm-card-top">
                                  <span className="nlm-sub-num">
                                    {stage.order}.{c.order}
                                  </span>
                                  <span className="nlm-count-text">
                                    {cNodes.length} 篇
                                    {cMust > 0 ? ` · ${cMust} 必读` : ""}
                                  </span>
                                </div>

                                {editing ? (
                                  <div
                                    className="nlm-inline-inputs"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <input
                                      value={c.title}
                                      aria-label="编辑细分专题名称"
                                      onChange={(e) =>
                                        onUpdateCluster(c.id, {
                                          title: e.target.value,
                                        })
                                      }
                                    />
                                    <input
                                      value={c.summary}
                                      aria-label="编辑细分专题简介"
                                      onChange={(e) =>
                                        onUpdateCluster(c.id, {
                                          summary: e.target.value,
                                        })
                                      }
                                    />
                                  </div>
                                ) : (
                                  <>
                                    <h4>{c.title}</h4>
                                    <p className="nlm-card-desc">{c.summary}</p>
                                  </>
                                )}

                                <div className="nlm-hairline-bar">
                                  <div style={{ width: `${cPct}%` }} />
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}

                {editing && stages.length < 8 && (
                  <button
                    type="button"
                    className="nlm-add-stage-btn"
                    onClick={onAddStage}
                  >
                    <Plus size={14} />
                    新增一级子方向
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Floating Apple Frosted-Glass Canvas Controls */}
      <div className="nlm-floating-bar" aria-label="画布缩放与展开控制">
        <button
          type="button"
          className="nlm-zoom-btn"
          aria-label="缩小画布"
          disabled={zoom <= 0.65}
          onClick={() =>
            setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))
          }
        >
          <Minus size={13} />
        </button>
        <span className="nlm-zoom-val">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="nlm-zoom-btn"
          aria-label="放大画布"
          disabled={zoom >= 1.35}
          onClick={() =>
            setZoom((z) => Math.min(1.35, Number((z + 0.1).toFixed(2))))
          }
        >
          <Plus size={13} />
        </button>
        <i aria-hidden="true" />
        <button
          type="button"
          title="重置缩放与位置"
          onClick={() => {
            setZoom(1);
            if (viewportRef.current) {
              viewportRef.current.scrollTo({
                left: 0,
                top: 0,
                behavior: "smooth",
              });
            }
          }}
        >
          <RotateCcw size={12} />
          重置
        </button>
        <i aria-hidden="true" />
        <button
          type="button"
          onClick={() => {
            setRootCollapsed(false);
            onToggleAll(!anyStageExpanded);
          }}
        >
          {anyStageExpanded ? "收起二级专题" : "展开全部专题"}
        </button>
      </div>
    </div>
  );
}
