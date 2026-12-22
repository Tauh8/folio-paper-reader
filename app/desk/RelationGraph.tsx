"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Focus,
  LocateFixed,
  Maximize2,
  Minus,
  Network,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { LibraryState, Paper } from "./data";
import {
  buildRelationGraph,
  recommendedAuthorThreshold,
  type GraphNode,
  type RelationGraphData,
} from "./libraryMeta";
import {
  buildFlatGraphState,
  computeGraphBounds,
  createGraphLayoutRunner,
  SpatialGrid,
  type FlatGraphState,
  type LayoutRunner,
} from "./graphEngine";
import {
  scholarCacheKey,
  type ScholarMetricKey,
  type ScholarRankRecord,
} from "./easyscholar";
import { PaperRelationMetaSection } from "./PaperInspectorDialog";

type Camera = {
  x: number;
  y: number;
  scale: number;
};

type ThemeColors = {
  paperFill: string;
  paperStroke: string;
  authorFill: string;
  authorStroke: string;
  venueFill: string;
  venueStroke: string;
  selectedStroke: string;
  matchedStroke: string;
  edgeAuthor: string;
  edgeAuthorFocus: string;
  edgeVenue: string;
  edgeVenueFocus: string;
  edgeManual: string;
  labelPaper: string;
  labelAuthor: string;
  labelVenue: string;
  labelHalo: string;
};

function readThemeColors(): ThemeColors {
  const dark =
    typeof document !== "undefined" &&
    document.documentElement.dataset.theme === "dark";
  if (dark) {
    return {
      paperFill: "#5bc6a7",
      paperStroke: "#1b2228",
      authorFill: "#1f262d",
      authorStroke: "#e49d47",
      venueFill: "#5c9ce6",
      venueStroke: "#1b2228",
      selectedStroke: "#f07251",
      matchedStroke: "#f0a93b",
      edgeAuthor: "rgba(160, 178, 198, 0.24)",
      edgeAuthorFocus: "rgba(228, 157, 71, 0.85)",
      edgeVenue: "rgba(116, 168, 232, 0.24)",
      edgeVenueFocus: "rgba(116, 168, 232, 0.88)",
      edgeManual: "#ee7556",
      labelPaper: "#e6edf3",
      labelAuthor: "#f0b468",
      labelVenue: "#8bbcf4",
      labelHalo: "rgba(20, 26, 32, 0.9)",
    };
  }
  return {
    paperFill: "#0d7a62",
    paperStroke: "#ffffff",
    authorFill: "#ffffff",
    authorStroke: "#c67c2c",
    venueFill: "#3c72ad",
    venueStroke: "#ffffff",
    selectedStroke: "#e05a37",
    matchedStroke: "#d98218",
    edgeAuthor: "rgba(112, 128, 144, 0.26)",
    edgeAuthorFocus: "rgba(198, 124, 44, 0.88)",
    edgeVenue: "rgba(68, 114, 168, 0.26)",
    edgeVenueFocus: "rgba(60, 114, 173, 0.88)",
    edgeManual: "#d85a3a",
    labelPaper: "#1d2935",
    labelAuthor: "#9b5c15",
    labelVenue: "#275386",
    labelHalo: "rgba(255, 255, 255, 0.92)",
  };
}

function shortLabel(text: string, max = 26): string {
  const t = text.trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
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
  const [hideIsolatedOverride, setHideIsolatedOverride] = useState<
    boolean | null
  >(null);
  const [authorThresholdOverride, setAuthorThresholdOverride] = useState<
    number | null
  >(null);
  const [egoNodeId, setEgoNodeId] = useState<string>("");
  const [egoHops, setEgoHops] = useState<1 | 2>(1);
  const [findQuery, setFindQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [hubView, setHubView] = useState<{
    id: string;
    filter: string;
    limit: number;
  }>({ id: "", filter: "", limit: 50 });
  const [settledGraph, setSettledGraph] = useState<RelationGraphData | null>(
    null,
  );

  const hubFilter = hubView.id === selectedId ? hubView.filter : "";
  const hubLimit = hubView.id === selectedId ? hubView.limit : 50;

  const hideIsolated = hideIsolatedOverride ?? papers.length > 120;
  const minAuthorPapers =
    authorThresholdOverride ?? recommendedAuthorThreshold(papers.length);

  const graph = useMemo(
    () =>
      buildRelationGraph(papers, state, {
        showAuthors,
        showVenues,
        showManual,
        minAuthorPapers,
        hideIsolated,
        focusNodeId: egoNodeId || undefined,
        focusHops: egoHops,
      }),
    [
      papers,
      state,
      showAuthors,
      showVenues,
      showManual,
      minAuthorPapers,
      hideIsolated,
      egoNodeId,
      egoHops,
    ],
  );

  const layoutSettled = settledGraph === graph;

  const byPaperId = useMemo(
    () => new Map(allPapers.map((p) => [p.id, p])),
    [allPapers],
  );

  const nodeById = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, n])),
    [graph.nodes],
  );

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      let a = map.get(e.source);
      if (!a) {
        a = new Set();
        map.set(e.source, a);
      }
      let b = map.get(e.target);
      if (!b) {
        b = new Set();
        map.set(e.target, b);
      }
      a.add(e.target);
      b.add(e.source);
    }
    return map;
  }, [graph.edges]);

  // Pre-sort node indices by importance (degree + kind) once per graph change for fast LOD label placement
  const labelPriorityOrder = useMemo(() => {
    const indices = Array.from({ length: graph.nodes.length }, (_, i) => i);
    indices.sort((a, b) => {
      const na = graph.nodes[a];
      const nb = graph.nodes[b];
      const kindBoostA = na.kind === "venue" ? 3 : na.kind === "author" ? 1 : 0;
      const kindBoostB = nb.kind === "venue" ? 3 : nb.kind === "author" ? 1 : 0;
      return nb.degree + kindBoostB - (na.degree + kindBoostA);
    });
    return indices;
  }, [graph.nodes]);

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

  // Refs for zero-React-re-render 60fps Canvas loop
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef({ w: 960, h: 600, dpr: 1 });
  const cameraRef = useRef<Camera>({ x: 480, y: 300, scale: 1 });
  const flatRef = useRef<FlatGraphState | null>(null);
  const nodesDataRef = useRef<GraphNode[]>(graph.nodes);
  const adjacencyRef = useRef(adjacency);
  const labelOrderRef = useRef(labelPriorityOrder);
  const matchedIdsRef = useRef(matchedNodeIds);
  const selectedIdRef = useRef(selectedId);
  const hoveredIdxRef = useRef(-1);
  const themeRef = useRef<ThemeColors>(readThemeColors());
  const gridRef = useRef(new SpatialGrid(48));
  const gridDirtyRef = useRef(true);
  const runnerRef = useRef<LayoutRunner | null>(null);
  const prevPositionsRef = useRef<Map<string, { x: number; y: number }>>(
    new Map(),
  );
  const renderRafRef = useRef(0);
  const dragRef = useRef<{
    index: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const drawCanvas = useCallback(() => {
    renderRafRef.current = 0;
    const canvas = canvasRef.current;
    const flat = flatRef.current;
    if (!canvas || !flat) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { w, h, dpr } = sizeRef.current;
    const cam = cameraRef.current;
    const colors = themeRef.current;
    const nodes = nodesDataRef.current;
    const { count, x, y, radius, kindCode, edgeSrc, edgeDst, edgeKind } = flat;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (count === 0) return;

    // Visible world rectangle for Frustum Culling
    const padWorld = 64 / Math.max(0.05, cam.scale);
    const minWX = -cam.x / cam.scale - padWorld;
    const maxWX = (w - cam.x) / cam.scale + padWorld;
    const minWY = -cam.y / cam.scale - padWorld;
    const maxWY = (h - cam.y) / cam.scale + padWorld;

    const hoveredIdx = hoveredIdxRef.current;
    const hoveredId =
      hoveredIdx >= 0 && hoveredIdx < count ? nodes[hoveredIdx]?.id || "" : "";
    const focusId = hoveredId || selectedIdRef.current;
    const focusIdx = focusId ? (flat.idToIndex.get(focusId) ?? -1) : -1;
    const focusNeighbors = focusId ? adjacencyRef.current.get(focusId) : null;
    const matchedIds = matchedIdsRef.current;
    const hasFocus = focusIdx !== -1;

    ctx.save();
    ctx.translate(cam.x, cam.y);
    ctx.scale(cam.scale, cam.scale);

    const edgeLen = edgeSrc.length;
    // LOD: when viewing thousands of edges zoomed far out without focus, keep background subtle
    const denseBackground = edgeLen > 3500 && cam.scale < 0.35 && !hasFocus;
    const invScale = 1 / Math.max(0.25, Math.min(2.2, cam.scale));

    // 1. Batched Edges (one stroke call per kind -> <1.5ms even for 10,000+ edges)
    const drawEdgePass = (kind: number, focusedOnly: boolean) => {
      if (!focusedOnly && denseBackground && kind === 0) return;
      ctx.beginPath();
      let segments = 0;
      for (let e = 0; e < edgeLen; e++) {
        if (edgeKind[e] !== kind) continue;
        const a = edgeSrc[e];
        const b = edgeDst[e];
        const isIncident = hasFocus && (a === focusIdx || b === focusIdx);
        if (focusedOnly ? !isIncident : hasFocus && isIncident) continue;

        const ax = x[a];
        const ay = y[a];
        const bx = x[b];
        const by = y[b];
        // Frustum cull edges completely outside viewport
        if (
          (ax < minWX && bx < minWX) ||
          (ax > maxWX && bx > maxWX) ||
          (ay < minWY && by < minWY) ||
          (ay > maxWY && by > maxWY)
        ) {
          continue;
        }
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        segments += 1;
      }
      if (!segments) return;

      ctx.save();
      if (kind === 1) {
        ctx.setLineDash([4 * invScale, 4 * invScale]);
      }
      if (focusedOnly) {
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = (kind === 2 ? 2.5 : 1.7) * invScale;
        ctx.strokeStyle =
          kind === 2
            ? colors.edgeManual
            : kind === 1
              ? colors.edgeVenueFocus
              : colors.edgeAuthorFocus;
      } else {
        ctx.globalAlpha = hasFocus ? 0.1 : edgeLen > 2000 ? 0.42 : 0.78;
        ctx.lineWidth = (kind === 2 ? 2.1 : 1.15) * invScale;
        ctx.strokeStyle =
          kind === 2
            ? colors.edgeManual
            : kind === 1
              ? colors.edgeVenue
              : colors.edgeAuthor;
      }
      ctx.stroke();
      ctx.restore();
    };

    drawEdgePass(0, false);
    drawEdgePass(1, false);
    drawEdgePass(2, false);
    if (hasFocus) {
      drawEdgePass(0, true);
      drawEdgePass(1, true);
      drawEdgePass(2, true);
    }

    // 2. Nodes (frustum-culled, dimmed first, active & selected on top)
    const strokeW = Math.min(2.4, Math.max(0.8, 1.8 * invScale));
    const drawNode = (i: number, dim: boolean, emphasize: boolean) => {
      const nx = x[i];
      const ny = y[i];
      const r = radius[i];
      if (
        nx + r < minWX ||
        nx - r > maxWX ||
        ny + r < minWY ||
        ny - r > maxWY
      ) {
        return;
      }
      const kind = kindCode[i];
      const node = nodes[i];
      const isSelected = node.id === selectedIdRef.current;
      const isHovered = i === hoveredIdx;
      const isMatched = matchedIds.has(node.id);

      ctx.globalAlpha = dim ? 0.16 : 1;

      if (kind === 2) {
        drawRoundedRect(
          ctx,
          nx - r,
          ny - r,
          r * 2,
          r * 2,
          Math.min(5, r * 0.5),
        );
        ctx.fillStyle = colors.venueFill;
        ctx.fill();
        ctx.lineWidth =
          isSelected || isHovered || isMatched ? strokeW * 1.65 : strokeW;
        ctx.strokeStyle = isSelected
          ? colors.selectedStroke
          : isMatched
            ? colors.matchedStroke
            : colors.venueStroke;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(nx, ny, emphasize ? r * 1.12 : r, 0, Math.PI * 2);
        ctx.fillStyle = kind === 1 ? colors.authorFill : colors.paperFill;
        ctx.fill();
        ctx.lineWidth =
          isSelected || isHovered || isMatched
            ? strokeW * 1.65
            : kind === 1
              ? strokeW * 1.2
              : strokeW;
        ctx.strokeStyle = isSelected
          ? colors.selectedStroke
          : isMatched
            ? colors.matchedStroke
            : kind === 1
              ? colors.authorStroke
              : colors.paperStroke;
        ctx.stroke();
      }
    };

    const topIndices: number[] = [];
    for (let i = 0; i < count; i++) {
      const node = nodes[i];
      const isSelected = node.id === selectedIdRef.current;
      const isHovered = i === hoveredIdx;
      const isMatched = matchedIds.has(node.id);
      const isNeighbor =
        !hasFocus || i === focusIdx || focusNeighbors?.has(node.id);
      if (isSelected || isHovered || isMatched) {
        topIndices.push(i);
        continue;
      }
      if (!isNeighbor) {
        drawNode(i, true, false);
      }
    }
    if (hasFocus) {
      for (let i = 0; i < count; i++) {
        const node = nodes[i];
        if (
          node.id === selectedIdRef.current ||
          i === hoveredIdx ||
          matchedIds.has(node.id)
        ) {
          continue;
        }
        if (i === focusIdx || focusNeighbors?.has(node.id)) {
          drawNode(i, false, false);
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        const node = nodes[i];
        if (
          node.id === selectedIdRef.current ||
          i === hoveredIdx ||
          matchedIds.has(node.id)
        ) {
          continue;
        }
        drawNode(i, false, false);
      }
    }
    for (let k = 0; k < topIndices.length; k++) {
      drawNode(topIndices[k], false, true);
    }

    ctx.restore();

    // 3. Collision-Free LOD Labels in crisp screen space (never overlapping, capped per frame)
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";

    const placedBoxes: [number, number, number, number][] = [];
    const maxLabels = hasFocus ? 42 : cam.scale >= 0.9 ? 54 : 30;
    const overlaps = (x0: number, y0: number, x1: number, y1: number) => {
      for (let b = 0; b < placedBoxes.length; b++) {
        const box = placedBoxes[b];
        if (x0 < box[2] && x1 > box[0] && y0 < box[3] && y1 > box[1]) {
          return true;
        }
      }
      return false;
    };

    const tryDrawLabel = (i: number, force: boolean) => {
      if (!force && placedBoxes.length >= maxLabels) return;
      const sx = x[i] * cam.scale + cam.x;
      const sy = y[i] * cam.scale + cam.y;
      const sr = radius[i] * cam.scale;
      if (sx < -80 || sx > w + 80 || sy < -40 || sy > h + 40) return;

      const node = nodes[i];
      const text = shortLabel(node.label, node.kind === "paper" ? 28 : 20);
      const fontSize =
        node.kind === "venue" ? 11.5 : node.kind === "author" ? 10.5 : 11;
      const weight = node.kind === "venue" || force ? 620 : 520;
      ctx.font = `${weight} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif`;

      const tw = ctx.measureText(text).width + 8;
      const th = fontSize + 5;
      const ly = sy + Math.max(4, sr + 4);
      const bx0 = sx - tw * 0.5;
      const by0 = ly - 1;
      const bx1 = sx + tw * 0.5;
      const by1 = ly + th;

      if (!force && overlaps(bx0, by0, bx1, by1)) return;
      placedBoxes.push([bx0, by0, bx1, by1]);

      ctx.lineWidth = 3.5;
      ctx.strokeStyle = colors.labelHalo;
      ctx.strokeText(text, sx, ly);
      ctx.fillStyle =
        node.kind === "venue"
          ? colors.labelVenue
          : node.kind === "author"
            ? colors.labelAuthor
            : colors.labelPaper;
      ctx.fillText(text, sx, ly);
    };

    // Priority 1: hovered, selected, search matches
    for (let k = 0; k < topIndices.length; k++) {
      tryDrawLabel(topIndices[k], true);
    }

    // Priority 2: neighbors when focused, or degree-ranked LOD nodes when browsing
    const order = labelOrderRef.current;
    for (let k = 0; k < order.length && placedBoxes.length < maxLabels; k++) {
      const i = order[k];
      const node = nodes[i];
      if (
        i === hoveredIdx ||
        node.id === selectedIdRef.current ||
        matchedIds.has(node.id)
      ) {
        continue;
      }
      if (hasFocus) {
        if (!focusNeighbors?.has(node.id)) continue;
        tryDrawLabel(i, false);
      } else {
        // Zoom-aware LOD: far out -> venues & top authors only; zoomed in -> papers appear cleanly
        if (node.kind === "paper" && cam.scale < 0.65 && count > 45) continue;
        if (node.kind === "author" && cam.scale < 0.28 && node.degree < 4)
          continue;
        tryDrawLabel(i, false);
      }
    }

    ctx.restore();
  }, []);

  const scheduleRender = useCallback(() => {
    if (!renderRafRef.current) {
      renderRafRef.current = requestAnimationFrame(drawCanvas);
    }
  }, [drawCanvas]);

  const fitView = useCallback(() => {
    const flat = flatRef.current;
    const { w, h } = sizeRef.current;
    if (!flat || flat.count === 0) {
      cameraRef.current = { x: w * 0.5, y: h * 0.5, scale: 1 };
      scheduleRender();
      return;
    }
    const bounds = computeGraphBounds(flat.x, flat.y, flat.count);
    const padX = Math.min(84, w * 0.1);
    const padY = Math.min(96, h * 0.14);
    const scale = Math.max(
      0.08,
      Math.min(
        1.35,
        Math.min((w - padX * 2) / bounds.width, (h - padY * 2) / bounds.height),
      ),
    );
    cameraRef.current = {
      scale,
      x: w * 0.5 - bounds.cx * scale,
      y: h * 0.5 - bounds.cy * scale,
    };
    scheduleRender();
  }, [scheduleRender]);

  const focusOnNodeId = useCallback(
    (id: string) => {
      setSelectedId(id);
      selectedIdRef.current = id;
      const flat = flatRef.current;
      if (!flat) return;
      const idx = flat.idToIndex.get(id);
      if (idx === undefined) return;
      const { w, h } = sizeRef.current;
      const scale = Math.max(cameraRef.current.scale, 1.05);
      cameraRef.current = {
        scale,
        x: w * 0.5 - flat.x[idx] * scale,
        y: h * 0.5 - flat.y[idx] * scale,
      };
      scheduleRender();
    },
    [scheduleRender],
  );

  // Keep lightweight refs synced with React state changes
  useEffect(() => {
    selectedIdRef.current = selectedId;
    scheduleRender();
  }, [selectedId, scheduleRender]);

  useEffect(() => {
    matchedIdsRef.current = matchedNodeIds;
    scheduleRender();
  }, [matchedNodeIds, scheduleRender]);

  useEffect(() => {
    nodesDataRef.current = graph.nodes;
    adjacencyRef.current = adjacency;
    labelOrderRef.current = labelPriorityOrder;
  }, [graph.nodes, adjacency, labelPriorityOrder]);

  // Observe canvas container resize & theme changes
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const updateSize = () => {
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(240, Math.round(rect.width));
      const h = Math.max(240, Math.round(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current = { w, h, dpr };
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      scheduleRender();
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(wrap);

    const mo = new MutationObserver(() => {
      themeRef.current = readThemeColors();
      scheduleRender();
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      ro.disconnect();
      mo.disconnect();
      if (renderRafRef.current) {
        cancelAnimationFrame(renderRafRef.current);
        renderRafRef.current = 0;
      }
    };
  }, [scheduleRender]);

  // Start off-main-thread Barnes-Hut Web Worker layout whenever graph topology changes
  useEffect(() => {
    runnerRef.current?.terminate();
    runnerRef.current = null;

    const flat = buildFlatGraphState({
      nodes: graph.nodes,
      edges: graph.edges,
      previousPositions: prevPositionsRef.current,
    });
    flatRef.current = flat;
    nodesDataRef.current = graph.nodes;
    hoveredIdxRef.current = -1;
    gridDirtyRef.current = true;

    // Frame immediately so even before first Worker message arrives, canvas isn't blank
    fitView();

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const runner = createGraphLayoutRunner(flat, {
      reducedMotion,
      onFrame: (nx, ny, meta) => {
        if (flatRef.current !== flat) return;
        flat.x = nx;
        flat.y = ny;
        gridDirtyRef.current = true;
        if (meta.initial) {
          fitView();
        } else {
          scheduleRender();
        }
        if (meta.done) {
          setSettledGraph(graph);
          const nextCache = new Map<string, { x: number; y: number }>();
          for (let i = 0; i < flat.count; i++) {
            nextCache.set(graph.nodes[i].id, { x: flat.x[i], y: flat.y[i] });
          }
          prevPositionsRef.current = nextCache;
        }
      },
    });
    runnerRef.current = runner;

    return () => {
      runner.terminate();
      if (runnerRef.current === runner) runnerRef.current = null;
    };
  }, [graph, fitView, scheduleRender]);

  // Native non-passive wheel listener for smooth cursor-anchored zoom
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const cam = cameraRef.current;
      const nextScale = Math.max(0.06, Math.min(4.0, cam.scale * factor));
      cameraRef.current = {
        scale: nextScale,
        x: mx - ((mx - cam.x) / cam.scale) * nextScale,
        y: my - ((my - cam.y) / cam.scale) * nextScale,
      };
      scheduleRender();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [scheduleRender]);

  const hitTestClient = useCallback((clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const flat = flatRef.current;
    if (!canvas || !flat || flat.count === 0) return -1;
    if (gridDirtyRef.current) {
      gridRef.current.rebuild(flat.x, flat.y, flat.count);
      gridDirtyRef.current = false;
    }
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    const wx = (clientX - rect.left - cam.x) / cam.scale;
    const wy = (clientY - rect.top - cam.y) / cam.scale;
    const padWorld = 6 / Math.max(0.25, cam.scale);
    return gridRef.current.hitTest(
      wx,
      wy,
      flat.x,
      flat.y,
      flat.radius,
      padWorld,
    );
  }, []);

  const selectedNode = selectedId ? (nodeById.get(selectedId) ?? null) : null;
  const selectedPaper = selectedNode?.paperId
    ? (byPaperId.get(selectedNode.paperId) ?? null)
    : null;
  const egoNode = egoNodeId ? (nodeById.get(egoNodeId) ?? null) : null;

  const connectedPapersForHub = useMemo(() => {
    if (!selectedNode || selectedNode.kind === "paper") return [];
    const neighbors = adjacency.get(selectedNode.id);
    if (!neighbors) return [];
    const needle = hubFilter.trim().toLowerCase();
    const out: Paper[] = [];
    for (const nid of neighbors) {
      if (!nid.startsWith("paper:")) continue;
      const p = byPaperId.get(nid.slice(6));
      if (!p) continue;
      if (
        needle &&
        !p.title.toLowerCase().includes(needle) &&
        !(titles[p.id] || "").toLowerCase().includes(needle) &&
        !(p.authors || "").toLowerCase().includes(needle)
      ) {
        continue;
      }
      out.push(p);
    }
    return out;
  }, [selectedNode, adjacency, byPaperId, hubFilter, titles]);

  const zoomBy = (factor: number) => {
    const { w, h } = sizeRef.current;
    const cam = cameraRef.current;
    const nextScale = Math.max(0.06, Math.min(4.0, cam.scale * factor));
    cameraRef.current = {
      scale: nextScale,
      x: w * 0.5 - ((w * 0.5 - cam.x) / cam.scale) * nextScale,
      y: h * 0.5 - ((h * 0.5 - cam.y) / cam.scale) * nextScale,
    };
    scheduleRender();
  };

  const showScaleControls =
    papers.length >= 60 ||
    graph.stats.isolatedHidden > 0 ||
    authorThresholdOverride !== null;

  return (
    <section className="relation-graph-shell" aria-label="文献关系图谱">
      <div className="rg-canvas-wrap" ref={wrapRef}>
        {/* Top floating controls */}
        <div className="rg-toolbar">
          <div className="rg-toolbar-left">
            <form
              className="rg-search"
              onSubmit={(e) => {
                e.preventDefault();
                const firstId = Array.from(matchedNodeIds)[0];
                if (firstId) focusOnNodeId(firstId);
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
                <>
                  <span className="rg-search-count">{matchedNodeIds.size}</span>
                  <button
                    type="button"
                    aria-label="清除搜索"
                    onClick={() => setFindQuery("")}
                  >
                    <X size={12} />
                  </button>
                </>
              )}
            </form>

            {egoNodeId && (
              <div
                className="rg-ego-pill"
                role="region"
                aria-label="局部关联模式"
              >
                <button
                  type="button"
                  className="rg-ego-back"
                  onClick={() => setEgoNodeId("")}
                >
                  <ArrowLeft size={12} />
                  返回全图
                </button>
                <span className="rg-ego-name" title={egoNode?.label}>
                  {shortLabel(egoNode?.label || "局部节点", 16)}
                </span>
                <div className="rg-ego-hops" role="group" aria-label="展开跳数">
                  {([1, 2] as const).map((h) => (
                    <button
                      key={h}
                      type="button"
                      aria-pressed={egoHops === h}
                      onClick={() => setEgoHops(h)}
                    >
                      {h}跳
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rg-zoom-btns">
            <button
              type="button"
              title="缩小"
              aria-label="缩小图谱"
              onClick={() => zoomBy(0.82)}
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
              onClick={() => zoomBy(1.22)}
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        <canvas
          ref={canvasRef}
          className="rg-canvas"
          role="img"
          aria-label={`文献关系图谱，当前显示 ${graph.stats.papers} 篇论文与 ${graph.edges.length} 条关系连线`}
          data-nodes={graph.nodes.length}
          data-edges={graph.edges.length}
          data-papers={graph.stats.papers}
          data-manual-edges={graph.stats.manualLinks}
          data-layout-ready={layoutSettled ? "true" : "false"}
          onPointerDown={(e) => {
            const idx = hitTestClient(e.clientX, e.clientY);
            e.currentTarget.setPointerCapture(e.pointerId);
            if (idx !== -1) {
              dragRef.current = {
                index: idx,
                startX: e.clientX,
                startY: e.clientY,
                moved: false,
              };
            } else {
              panRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                origX: cameraRef.current.x,
                origY: cameraRef.current.y,
                moved: false,
              };
            }
          }}
          onPointerMove={(e) => {
            const canvas = canvasRef.current;
            const flat = flatRef.current;
            if (!canvas || !flat) return;

            if (dragRef.current) {
              const dist = Math.hypot(
                e.clientX - dragRef.current.startX,
                e.clientY - dragRef.current.startY,
              );
              if (!dragRef.current.moved && dist < 4) return;
              dragRef.current.moved = true;
              const rect = canvas.getBoundingClientRect();
              const cam = cameraRef.current;
              const wx = (e.clientX - rect.left - cam.x) / cam.scale;
              const wy = (e.clientY - rect.top - cam.y) / cam.scale;
              const idx = dragRef.current.index;
              flat.x[idx] = wx;
              flat.y[idx] = wy;
              gridDirtyRef.current = true;
              runnerRef.current?.pinNode(idx, wx, wy);
              scheduleRender();
              return;
            }

            if (panRef.current) {
              const dx = e.clientX - panRef.current.startX;
              const dy = e.clientY - panRef.current.startY;
              if (!panRef.current.moved && Math.hypot(dx, dy) >= 3) {
                panRef.current.moved = true;
              }
              cameraRef.current = {
                ...cameraRef.current,
                x: panRef.current.origX + dx,
                y: panRef.current.origY + dy,
              };
              scheduleRender();
              return;
            }

            const hit = hitTestClient(e.clientX, e.clientY);
            if (hit !== hoveredIdxRef.current) {
              hoveredIdxRef.current = hit;
              canvas.style.cursor = hit !== -1 ? "pointer" : "grab";
              scheduleRender();
            }
          }}
          onPointerUp={(e) => {
            if (dragRef.current) {
              const { index, moved } = dragRef.current;
              dragRef.current = null;
              if (moved) {
                runnerRef.current?.unpinNode();
              } else {
                const node = nodesDataRef.current[index];
                if (node) setSelectedId(node.id);
              }
              return;
            }
            if (panRef.current) {
              const wasMoved = panRef.current.moved;
              panRef.current = null;
              if (!wasMoved) {
                const hit = hitTestClient(e.clientX, e.clientY);
                if (hit === -1) setSelectedId("");
              }
            }
          }}
          onPointerLeave={() => {
            if (hoveredIdxRef.current !== -1) {
              hoveredIdxRef.current = -1;
              scheduleRender();
            }
          }}
          onDoubleClick={(e) => {
            const hit = hitTestClient(e.clientX, e.clientY);
            if (hit === -1) return;
            const node = nodesDataRef.current[hit];
            if (!node) return;
            if (node.paperId) {
              const p = byPaperId.get(node.paperId);
              if (p) onOpenPaper(p);
            } else {
              setSelectedId(node.id);
              setEgoNodeId(node.id);
              setEgoHops(1);
            }
          }}
        />

        {/* Bottom legend + relation & density controls */}
        <div className="rg-legend" role="group" aria-label="图谱关系图例与过滤">
          <span className="rg-legend-stat">
            <Network size={13} />
            {graph.stats.isolatedHidden > 0
              ? `${graph.stats.papers} / ${graph.stats.totalPapers} 篇论文`
              : `${graph.stats.papers} 篇论文`}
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

          {showScaleControls && !egoNodeId && (
            <>
              <button
                type="button"
                className={"rg-legend-chip" + (hideIsolated ? " active" : "")}
                aria-pressed={hideIsolated}
                title="隐藏没有任何关联边的孤立论文"
                onClick={() => setHideIsolatedOverride(!hideIsolated)}
              >
                仅看有关联
              </button>
              {showAuthors && (
                <label
                  className="rg-threshold-select"
                  title="共同作者最少关联文献数"
                >
                  <span>作者</span>
                  <select
                    aria-label="共同作者最少关联文献数"
                    value={minAuthorPapers}
                    onChange={(e) =>
                      setAuthorThresholdOverride(Number(e.target.value))
                    }
                  >
                    <option value={2}>≥2篇</option>
                    <option value={3}>≥3篇</option>
                    <option value={4}>≥4篇</option>
                    <option value={5}>≥5篇</option>
                  </select>
                </label>
              )}
            </>
          )}

          <span className="rg-legend-tip">单击查看 · 双击打开或聚焦</span>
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
                title={
                  egoNodeId === selectedNode.id
                    ? "返回全图视图"
                    : "仅看该节点的局部关联网络"
                }
                aria-label="局部关联聚焦"
                className={egoNodeId === selectedNode.id ? "active" : undefined}
                onClick={() => {
                  if (egoNodeId === selectedNode.id) {
                    setEgoNodeId("");
                  } else {
                    setEgoNodeId(selectedNode.id);
                    setEgoHops(1);
                  }
                }}
              >
                <Focus size={13} />
              </button>
              <button
                type="button"
                title="居中聚焦"
                onClick={() => focusOnNodeId(selectedNode.id)}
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
                  const targetId = `paper:${p.id}`;
                  if (nodeById.has(targetId)) focusOnNodeId(targetId);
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
              {egoNodeId !== selectedNode.id && (
                <button
                  type="button"
                  className="rg-ego-action-btn"
                  onClick={() => {
                    setEgoNodeId(selectedNode.id);
                    setEgoHops(1);
                  }}
                >
                  <Focus size={13} />
                  仅看该节点局部关联图
                </button>
              )}
              {(adjacency.get(selectedNode.id)?.size ?? 0) > 16 && (
                <div className="rg-hub-filter">
                  <Search size={12} />
                  <input
                    value={hubFilter}
                    onChange={(e) =>
                      setHubView({
                        id: selectedId,
                        filter: e.target.value,
                        limit: 50,
                      })
                    }
                    placeholder="筛选关联文献…"
                    aria-label="筛选该节点关联文献"
                  />
                </div>
              )}
              <div className="rg-hub-papers">
                {connectedPapersForHub.slice(0, hubLimit).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="rg-hub-paper-btn"
                    onClick={() => {
                      const targetId = `paper:${p.id}`;
                      if (nodeById.has(targetId)) focusOnNodeId(targetId);
                    }}
                    onDoubleClick={() => onOpenPaper(p)}
                  >
                    <strong>{p.title}</strong>
                    <small>
                      {[p.venue, p.year || ""].filter(Boolean).join(" · ")}
                    </small>
                  </button>
                ))}
                {connectedPapersForHub.length > hubLimit && (
                  <button
                    type="button"
                    className="rg-hub-more-btn"
                    onClick={() =>
                      setHubView({
                        id: selectedId,
                        filter: hubFilter,
                        limit: hubLimit + 80,
                      })
                    }
                  >
                    展开更多（剩余 {connectedPapersForHub.length - hubLimit}{" "}
                    篇）
                  </button>
                )}
              </div>
            </div>
          )}
        </aside>
      )}
    </section>
  );
}
