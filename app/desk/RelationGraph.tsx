"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  LocateFixed,
  Maximize2,
  Minus,
  Network,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { LibraryState, Paper } from "./data";
import { buildRelationGraph, type GraphNode } from "./libraryMeta";
import {
  scholarCacheKey,
  type ScholarMetricKey,
  type ScholarRankRecord,
} from "./easyscholar";
import { PaperRelationMetaSection } from "./PaperInspectorDialog";

type SimNode = GraphNode & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
};

const VIEW_W = 960;
const VIEW_H = 600;

function nodeRadius(node: GraphNode): number {
  if (node.kind === "paper")
    return Math.min(20, 10 + Math.sqrt(node.degree) * 3.1);
  if (node.kind === "venue")
    return Math.min(17, 9 + Math.sqrt(node.degree) * 2.6);
  return Math.min(15, 7.5 + Math.sqrt(node.degree) * 2.2);
}

function shortLabel(text: string, max = 26): string {
  const t = text.trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

export default function RelationGraph({
  papers,
  allPapers,
  state,
  titles,
  scholarMap,
  scholarMetrics,
  scholarConfigured,
  onUpdateLibrary,
  onOpenPaper,
  onOpenScholarSettings,
}: {
  papers: Paper[];
  allPapers: Paper[];
  state: LibraryState;
  titles: Record<string, string>;
  scholarMap: Record<string, ScholarRankRecord>;
  scholarMetrics: ScholarMetricKey[];
  scholarConfigured: boolean;
  onUpdateLibrary: (fn: (s: LibraryState) => LibraryState) => void;
  onOpenPaper: (p: Paper) => void;
  onOpenScholarSettings: () => void;
}) {
  const [showAuthors, setShowAuthors] = useState(true);
  const [showVenues, setShowVenues] = useState(true);
  const [showManual, setShowManual] = useState(true);
  const [findQuery, setFindQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [hoveredId, setHoveredId] = useState<string>("");
  const [camera, setCamera] = useState({ x: 0, y: 0, scale: 1 });
  const [simNodes, setSimNodes] = useState<SimNode[]>([]);

  const svgRef = useRef<SVGSVGElement>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const energyRef = useRef(0);
  const dragNodeRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const graph = useMemo(
    () =>
      buildRelationGraph(papers, state, {
        showAuthors,
        showVenues,
        showManual,
      }),
    [papers, state, showAuthors, showVenues, showManual],
  );

  const byPaperId = useMemo(
    () => new Map(allPapers.map((p) => [p.id, p])),
    [allPapers],
  );

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      if (!map.has(e.source)) map.set(e.source, new Set());
      if (!map.has(e.target)) map.set(e.target, new Set());
      map.get(e.source)!.add(e.target);
      map.get(e.target)!.add(e.source);
    }
    return map;
  }, [graph.edges]);

  // Initialize positions & run force-directed layout
  useEffect(() => {
    const prevPos = new Map(
      nodesRef.current.map((n) => [n.id, { x: n.x, y: n.y }]),
    );
    const count = Math.max(1, graph.nodes.length);
    const ringR = Math.min(VIEW_W, VIEW_H) * 0.34;

    const simNodes: SimNode[] = graph.nodes.map((n, idx) => {
      const old = prevPos.get(n.id);
      const angle = (idx / count) * Math.PI * 2;
      const jitter = n.kind === "paper" ? 1 : n.kind === "venue" ? 0.58 : 0.78;
      return {
        ...n,
        radius: nodeRadius(n),
        x: old ? old.x : VIEW_W / 2 + Math.cos(angle) * ringR * jitter,
        y: old ? old.y : VIEW_H / 2 + Math.sin(angle) * ringR * jitter,
        vx: 0,
        vy: 0,
      };
    });
    nodesRef.current = simNodes;
    const nodeById = new Map(simNodes.map((n) => [n.id, n]));

    const stepPhysics = (alpha: number) => {
      const nLen = simNodes.length;
      const repulsion = nLen > 60 ? 2200 : 3400;
      for (let i = 0; i < nLen; i++) {
        const a = simNodes[i];
        // Gentle pull toward center so disconnected papers stay nicely clustered
        a.vx += (VIEW_W / 2 - a.x) * 0.012 * alpha;
        a.vy += (VIEW_H / 2 - a.y) * 0.012 * alpha;
        for (let j = i + 1; j < nLen; j++) {
          const b = simNodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distSq = dx * dx + dy * dy;
          if (distSq < 1) {
            dx = (i % 2 === 0 ? 1 : -1) * 0.8;
            dy = (j % 2 === 0 ? 1 : -1) * 0.8;
            distSq = dx * dx + dy * dy;
          }
          const dist = Math.sqrt(distSq);
          const minSep = a.radius + b.radius + 32;
          const force = (repulsion / distSq) * alpha;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
          if (dist < minSep) {
            const push = ((minSep - dist) / minSep) * 2.2 * alpha;
            a.vx -= (dx / dist) * push;
            a.vy -= (dy / dist) * push;
            b.vx += (dx / dist) * push;
            b.vy += (dy / dist) * push;
          }
        }
      }

      for (const e of graph.edges) {
        const a = nodeById.get(e.source);
        const b = nodeById.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const targetDist =
          e.kind === "manual" ? 96 : e.kind === "venue" ? 124 : 108;
        const stiffness = e.kind === "manual" ? 0.075 : 0.045;
        const pull = (dist - targetDist) * stiffness * alpha;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      let maxSpeed = 0;
      for (const node of simNodes) {
        if (dragNodeRef.current?.id === node.id && dragNodeRef.current.moved) {
          node.vx = 0;
          node.vy = 0;
          continue;
        }
        node.vx *= 0.82;
        node.vy *= 0.82;
        const speed = Math.hypot(node.vx, node.vy);
        if (speed > 18) {
          node.vx = (node.vx / speed) * 18;
          node.vy = (node.vy / speed) * 18;
        }
        node.x += node.vx;
        node.y += node.vy;
        if (speed > maxSpeed) maxSpeed = speed;
      }
      return maxSpeed;
    };

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Pre-settle cleanly so initial render already looks organized
    const warmup = reducedMotion ? 160 : 72;
    for (let k = 0; k < warmup; k++) {
      stepPhysics(Math.max(0.18, 1 - k / (warmup + 15)));
    }
    energyRef.current = reducedMotion ? 0 : 0.55;

    let raf = 0;
    const publish = () => setSimNodes(simNodes.map((n) => ({ ...n })));
    raf = requestAnimationFrame(() => {
      publish();
      if (reducedMotion) return;
      const loop = () => {
        const dragging = !!dragNodeRef.current?.moved;
        if (energyRef.current > 0.02 || dragging) {
          const alpha = dragging ? 0.32 : energyRef.current;
          const maxSpeed = stepPhysics(alpha);
          if (!dragging) {
            energyRef.current *= 0.96;
            if (maxSpeed < 0.08) energyRef.current = 0;
          }
          publish();
        }
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
  }, [graph]);

  const simById = useMemo(
    () => new Map(simNodes.map((n) => [n.id, n])),
    [simNodes],
  );

  const findNeedle = findQuery.trim().toLowerCase();
  const matchedNodeIds = useMemo(() => {
    if (!findNeedle) return new Set<string>();
    const set = new Set<string>();
    for (const n of graph.nodes) {
      const trans = n.paperId ? titles[n.paperId] || "" : "";
      if (
        n.label.toLowerCase().includes(findNeedle) ||
        (n.sublabel && n.sublabel.toLowerCase().includes(findNeedle)) ||
        trans.toLowerCase().includes(findNeedle)
      ) {
        set.add(n.id);
      }
    }
    return set;
  }, [findNeedle, graph.nodes, titles]);

  const focusId = hoveredId || selectedId;
  const focusNeighbors = focusId ? adjacency.get(focusId) : undefined;
  const selectedNode = selectedId ? (simById.get(selectedId) ?? null) : null;
  const selectedPaper = selectedNode?.paperId
    ? (byPaperId.get(selectedNode.paperId) ?? null)
    : null;

  const connectedPapersForHub = useMemo(() => {
    if (!selectedNode || selectedNode.kind === "paper") return [];
    const neighbors = adjacency.get(selectedNode.id);
    if (!neighbors) return [];
    const out: Paper[] = [];
    for (const nid of neighbors) {
      if (!nid.startsWith("paper:")) continue;
      const p = byPaperId.get(nid.slice(6));
      if (p) out.push(p);
    }
    return out;
  }, [selectedNode, adjacency, byPaperId]);

  function clientToGraph(clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return { x: VIEW_W / 2, y: VIEW_H / 2 };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * VIEW_W;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * VIEW_H;
    return {
      x: (sx - camera.x) / camera.scale,
      y: (sy - camera.y) / camera.scale,
    };
  }

  function focusOnNode(node: SimNode) {
    setSelectedId(node.id);
    const scale = Math.max(camera.scale, 1.15);
    setCamera({
      scale,
      x: VIEW_W / 2 - node.x * scale,
      y: VIEW_H / 2 - node.y * scale,
    });
  }

  function fitView() {
    if (!simNodes.length) {
      setCamera({ x: 0, y: 0, scale: 1 });
      return;
    }
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const n of simNodes) {
      minX = Math.min(minX, n.x - 40);
      maxX = Math.max(maxX, n.x + 40);
      minY = Math.min(minY, n.y - 40);
      maxY = Math.max(maxY, n.y + 40);
    }
    const w = Math.max(120, maxX - minX);
    const h = Math.max(120, maxY - minY);
    const scale = Math.max(
      0.45,
      Math.min(1.35, Math.min((VIEW_W - 80) / w, (VIEW_H - 80) / h)),
    );
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setCamera({
      scale,
      x: VIEW_W / 2 - cx * scale,
      y: VIEW_H / 2 - cy * scale,
    });
  }

  return (
    <section className="relation-graph-shell" aria-label="文献关系图谱">
      <div className="rg-canvas-wrap">
        {/* Top floating controls */}
        <div className="rg-toolbar">
          <form
            className="rg-search"
            onSubmit={(e) => {
              e.preventDefault();
              const firstId = Array.from(matchedNodeIds)[0];
              const node = firstId ? simById.get(firstId) : undefined;
              if (node) focusOnNode(node);
            }}
          >
            <Search size={13} />
            <input
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              placeholder="定位图谱中的论文、作者或会议…"
              aria-label="在图谱中定位节点"
            />
            {findQuery && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setFindQuery("")}
              >
                <X size={12} />
              </button>
            )}
          </form>

          <div className="rg-zoom-btns">
            <button
              type="button"
              title="缩小"
              aria-label="缩小图谱"
              onClick={() =>
                setCamera((c) => {
                  const s = Math.max(0.35, c.scale * 0.85);
                  return {
                    scale: s,
                    x: VIEW_W / 2 - ((VIEW_W / 2 - c.x) / c.scale) * s,
                    y: VIEW_H / 2 - ((VIEW_H / 2 - c.y) / c.scale) * s,
                  };
                })
              }
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              title="适应画面"
              aria-label="重置图谱视角"
              onClick={fitView}
            >
              <Maximize2 size={13} />
            </button>
            <button
              type="button"
              title="放大"
              aria-label="放大图谱"
              onClick={() =>
                setCamera((c) => {
                  const s = Math.min(2.6, c.scale * 1.18);
                  return {
                    scale: s,
                    x: VIEW_W / 2 - ((VIEW_W / 2 - c.x) / c.scale) * s,
                    y: VIEW_H / 2 - ((VIEW_H / 2 - c.y) / c.scale) * s,
                  };
                })
              }
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        <svg
          ref={svgRef}
          className="rg-svg"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          onWheel={(e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.1 : 0.9;
            setCamera((c) => {
              const s = Math.max(0.35, Math.min(2.8, c.scale * factor));
              const svg = svgRef.current;
              if (!svg) return { ...c, scale: s };
              const rect = svg.getBoundingClientRect();
              const sx =
                ((e.clientX - rect.left) / Math.max(1, rect.width)) * VIEW_W;
              const sy =
                ((e.clientY - rect.top) / Math.max(1, rect.height)) * VIEW_H;
              return {
                scale: s,
                x: sx - ((sx - c.x) / c.scale) * s,
                y: sy - ((sy - c.y) / c.scale) * s,
              };
            });
          }}
          onPointerDown={(e) => {
            if ((e.target as Element).closest(".rg-node")) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            panRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: camera.x,
              origY: camera.y,
            };
          }}
          onPointerMove={(e) => {
            if (dragNodeRef.current) {
              const dist = Math.hypot(
                e.clientX - dragNodeRef.current.startX,
                e.clientY - dragNodeRef.current.startY,
              );
              if (!dragNodeRef.current.moved && dist < 4) return;
              dragNodeRef.current.moved = true;
              const target = nodesRef.current.find(
                (n) => n.id === dragNodeRef.current!.id,
              );
              if (target) {
                const pt = clientToGraph(e.clientX, e.clientY);
                target.x = pt.x;
                target.y = pt.y;
                energyRef.current = 0.35;
                setSimNodes(nodesRef.current.map((n) => ({ ...n })));
              }
              return;
            }
            if (panRef.current && svgRef.current) {
              const rect = svgRef.current.getBoundingClientRect();
              const dx =
                ((e.clientX - panRef.current.startX) /
                  Math.max(1, rect.width)) *
                VIEW_W;
              const dy =
                ((e.clientY - panRef.current.startY) /
                  Math.max(1, rect.height)) *
                VIEW_H;
              setCamera((c) => ({
                ...c,
                x: panRef.current!.origX + dx,
                y: panRef.current!.origY + dy,
              }));
            }
          }}
          onPointerUp={() => {
            if (dragNodeRef.current && !dragNodeRef.current.moved) {
              setSelectedId(dragNodeRef.current.id);
            }
            dragNodeRef.current = null;
            panRef.current = null;
          }}
        >
          <g
            transform={`translate(${camera.x}, ${camera.y}) scale(${camera.scale})`}
          >
            {/* Edges */}
            {graph.edges.map((edge) => {
              const a = simById.get(edge.source);
              const b = simById.get(edge.target);
              if (!a || !b) return null;
              const active =
                !focusId || edge.source === focusId || edge.target === focusId;
              return (
                <line
                  key={edge.id}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  className={
                    `rg-edge is-${edge.kind}` +
                    (active ? " is-active" : " is-dim")
                  }
                />
              );
            })}

            {/* Nodes */}
            {simNodes.map((node) => {
              const isSelected = node.id === selectedId;
              const isMatched = matchedNodeIds.has(node.id);
              const isNeighbor =
                !focusId || node.id === focusId || focusNeighbors?.has(node.id);
              const showText =
                camera.scale >= 0.78 ||
                isSelected ||
                isMatched ||
                node.id === hoveredId ||
                node.degree >= 2;
              return (
                <g
                  key={node.id}
                  className={
                    `rg-node is-${node.kind}` +
                    (isSelected ? " is-selected" : "") +
                    (isMatched ? " is-matched" : "") +
                    (!isNeighbor ? " is-dim" : "")
                  }
                  transform={`translate(${node.x}, ${node.y})`}
                  onPointerEnter={() => setHoveredId(node.id)}
                  onPointerLeave={() => setHoveredId("")}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    dragNodeRef.current = {
                      id: node.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      moved: false,
                    };
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(node.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (node.paperId) {
                      const p = byPaperId.get(node.paperId);
                      if (p) onOpenPaper(p);
                    }
                  }}
                >
                  {node.kind === "venue" ? (
                    <rect
                      x={-node.radius}
                      y={-node.radius}
                      width={node.radius * 2}
                      height={node.radius * 2}
                      rx={5}
                    />
                  ) : (
                    <circle r={node.radius} />
                  )}
                  {showText && (
                    <text y={node.radius + 13} textAnchor="middle">
                      {shortLabel(
                        node.paperId && titles[node.paperId]
                          ? node.label
                          : node.label,
                        node.kind === "paper" ? 28 : 20,
                      )}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Bottom legend + relation toggles */}
        <div className="rg-legend" role="group" aria-label="图谱关系图例与过滤">
          <span className="rg-legend-stat">
            <Network size={13} />
            {graph.stats.papers} 篇论文
          </span>
          <button
            type="button"
            className={
              "rg-legend-toggle is-author" + (showAuthors ? " active" : "")
            }
            aria-pressed={showAuthors}
            onClick={() => setShowAuthors((v) => !v)}
          >
            <i />
            共同作者 ({graph.stats.authors})
          </button>
          <button
            type="button"
            className={
              "rg-legend-toggle is-venue" + (showVenues ? " active" : "")
            }
            aria-pressed={showVenues}
            onClick={() => setShowVenues((v) => !v)}
          >
            <i />
            相同出处 ({graph.stats.venues})
          </button>
          <button
            type="button"
            className={
              "rg-legend-toggle is-manual" + (showManual ? " active" : "")
            }
            aria-pressed={showManual}
            onClick={() => setShowManual((v) => !v)}
          >
            <i />
            手动关联 ({graph.stats.manualLinks})
          </button>
          <span className="rg-legend-tip">
            单击节点查看与关联 · 双击论文打开阅读
          </span>
        </div>
      </div>

      {/* Floating / side detail inspector */}
      {selectedNode && (
        <aside className="rg-inspector" aria-label="节点详情">
          <div className="rg-inspector-head">
            <span className={`rg-kind-pill is-${selectedNode.kind}`}>
              {selectedNode.kind === "paper"
                ? "论文节点"
                : selectedNode.kind === "author"
                  ? "共同作者"
                  : "相同出处"}
            </span>
            <div className="rg-inspector-head-btns">
              <button
                type="button"
                title="居中聚焦"
                onClick={() => focusOnNode(selectedNode)}
              >
                <LocateFixed size={13} />
              </button>
              <button
                type="button"
                aria-label="关闭详情"
                onClick={() => setSelectedId("")}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {selectedPaper ? (
            <div className="rg-inspector-body">
              <h3>{selectedPaper.title}</h3>
              {(titles[selectedPaper.id] || selectedPaper.translatedTitle) && (
                <p className="rg-inspector-sub">
                  {titles[selectedPaper.id] || selectedPaper.translatedTitle}
                </p>
              )}
              <p className="rg-inspector-meta">
                {[
                  selectedPaper.authors,
                  selectedPaper.venue,
                  selectedPaper.year || "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <button
                type="button"
                className="rg-open-paper-btn"
                onClick={() => onOpenPaper(selectedPaper)}
              >
                <BookOpen size={14} />
                打开论文阅读
              </button>

              <PaperRelationMetaSection
                paper={selectedPaper}
                papers={allPapers}
                state={state}
                titles={titles}
                scholarRecord={scholarMap[scholarCacheKey(selectedPaper.venue)]}
                scholarMetrics={scholarMetrics}
                scholarConfigured={scholarConfigured}
                onUpdateLibrary={onUpdateLibrary}
                onOpenPaper={(p) => {
                  const targetNode = simById.get(`paper:${p.id}`);
                  if (targetNode) focusOnNode(targetNode);
                  else onOpenPaper(p);
                }}
                onOpenScholarSettings={onOpenScholarSettings}
                compact
              />
            </div>
          ) : (
            <div className="rg-inspector-body">
              <h3>{selectedNode.label}</h3>
              <p className="rg-inspector-meta">{selectedNode.sublabel}</p>
              <div className="rg-hub-papers">
                {connectedPapersForHub.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="rg-hub-paper-btn"
                    onClick={() => {
                      const n = simById.get(`paper:${p.id}`);
                      if (n) focusOnNode(n);
                    }}
                    onDoubleClick={() => onOpenPaper(p)}
                  >
                    <strong>{p.title}</strong>
                    <small>
                      {[p.venue, p.year || ""].filter(Boolean).join(" · ")}
                    </small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      )}
    </section>
  );
}
