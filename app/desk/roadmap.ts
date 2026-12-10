export type RoadmapPaperInput = {
  id: string;
  title: string;
  translatedTitle?: string;
  authors: string;
  year: number;
  venue: string;
  folder: string;
  abstract?: string;
  pages?: number;
};

export type RoadmapRole =
  | "foundation"
  | "core"
  | "method"
  | "system"
  | "benchmark"
  | "survey"
  | "application";

export type RoadmapPriority = "must" | "recommended" | "optional";

export type RoadmapRelation =
  "prerequisite" | "extends" | "compares" | "applies";

export type StageAccent =
  "emerald" | "indigo" | "amber" | "sky" | "rose" | "violet";

export type RoadmapStage = {
  id: string;
  order: number;
  title: string;
  folderName: string;
  summary: string;
  accent: StageAccent;
};

export type RoadmapCluster = {
  id: string;
  stageId: string;
  order: number;
  title: string;
  folderName: string;
  summary: string;
};

export type HierarchyEdge = {
  from: string;
  to: string;
  relation: RoadmapRelation;
  label: string;
};

export type RoadmapNode = {
  paperId: string;
  stageId: string;
  clusterId?: string;
  order: number;
  role: RoadmapRole;
  priority: RoadmapPriority;
  headline: string;
  takeaway: string;
  keyConcepts: string[];
};

export type RoadmapEdge = {
  from: string;
  to: string;
  relation: RoadmapRelation;
  label: string;
};

export type ReorganizationBackup = {
  moved: Record<string, string | null>;
  addedFolders: string[];
};

export type FolderRoadmap = {
  id: string;
  folder: string;
  title: string;
  overview: string;
  readingAdvice: string;
  instruction?: string;
  stages: RoadmapStage[];
  clusters?: RoadmapCluster[];
  stageEdges?: HierarchyEdge[];
  clusterEdges?: HierarchyEdge[];
  nodes: RoadmapNode[];
  edges: RoadmapEdge[];
  status: "draft" | "approved";
  applyFolders: boolean;
  folderDepth?: 1 | 2;
  approvedAt?: number;
  updatedAt: number;
  reorganizationBackup?: ReorganizationBackup;
};

export type RoadmapStore = Record<string, FolderRoadmap>;

export const ROLE_LABELS: Record<RoadmapRole, string> = {
  foundation: "奠基",
  core: "核心",
  method: "方法",
  system: "系统",
  benchmark: "评测",
  survey: "综述",
  application: "应用",
};

export const PRIORITY_LABELS: Record<RoadmapPriority, string> = {
  must: "必读",
  recommended: "推荐",
  optional: "拓展",
};

export const RELATION_LABELS: Record<RoadmapRelation, string> = {
  prerequisite: "前置基础",
  extends: "演进扩展",
  compares: "路线对比",
  applies: "实践应用",
};

const VALID_ROLES = new Set<RoadmapRole>([
  "foundation",
  "core",
  "method",
  "system",
  "benchmark",
  "survey",
  "application",
]);

const VALID_PRIORITIES = new Set<RoadmapPriority>([
  "must",
  "recommended",
  "optional",
]);

const VALID_RELATIONS = new Set<RoadmapRelation>([
  "prerequisite",
  "extends",
  "compares",
  "applies",
]);

const ACCENTS: StageAccent[] = [
  "emerald",
  "indigo",
  "sky",
  "amber",
  "violet",
  "rose",
];

export function sanitizeFolderSegment(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
  return cleaned || fallback;
}

export function stageFolderPath(
  rootFolder: string,
  stage: RoadmapStage,
): string {
  const seg = sanitizeFolderSegment(
    stage.folderName || stage.title,
    `阶段 ${stage.order}`,
  );
  return rootFolder ? `${rootFolder} / ${seg}` : seg;
}

export function clusterFolderPath(
  rootFolder: string,
  stage: RoadmapStage,
  cluster: RoadmapCluster,
): string {
  const base = stageFolderPath(rootFolder, stage);
  const seg = sanitizeFolderSegment(
    cluster.folderName || cluster.title,
    `${String(cluster.order).padStart(2, "0")} ${cluster.title}`,
  );
  return `${base} / ${seg}`;
}

export function orderedClusters(
  roadmap: FolderRoadmap,
  stageId?: string,
): RoadmapCluster[] {
  const all = roadmap.clusters ?? [];
  const filtered = stageId ? all.filter((c) => c.stageId === stageId) : all;
  return [...filtered].sort((a, b) => a.order - b.order);
}

export function readRoadmaps(): RoadmapStore {
  try {
    const raw =
      typeof localStorage !== "undefined"
        ? localStorage.getItem("whale.roadmaps")
        : null;
    return raw ? (JSON.parse(raw) as RoadmapStore) : {};
  } catch {
    return {};
  }
}

export function saveRoadmaps(store: RoadmapStore): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem("whale.roadmaps", JSON.stringify(store));
}

export function findRoadmapForFolder(
  store: RoadmapStore,
  folderPath: string,
): FolderRoadmap | undefined {
  if (!folderPath) return undefined;
  const direct = store[folderPath];
  if (direct) return direct;
  let best: FolderRoadmap | undefined;
  for (const rm of Object.values(store)) {
    if (
      folderPath.startsWith(rm.folder + " / ") &&
      (!best || rm.folder.length > best.folder.length)
    ) {
      best = rm;
    }
  }
  return best;
}

export function findRoadmapForPaper(
  store: RoadmapStore,
  paperId: string,
): {
  roadmap: FolderRoadmap;
  node: RoadmapNode;
  stage: RoadmapStage;
  cluster?: RoadmapCluster;
  index: number;
  previous?: RoadmapNode;
  next?: RoadmapNode;
} | null {
  for (const roadmap of Object.values(store)) {
    if (roadmap.status !== "approved") continue;
    const ordered = orderedNodes(roadmap);
    const index = ordered.findIndex((n) => n.paperId === paperId);
    if (index < 0) continue;
    const node = ordered[index];
    const stage =
      roadmap.stages.find((s) => s.id === node.stageId) ?? roadmap.stages[0];
    if (!stage) continue;
    const cluster = node.clusterId
      ? roadmap.clusters?.find((c) => c.id === node.clusterId)
      : undefined;
    return {
      roadmap,
      node,
      stage,
      cluster,
      index,
      previous: index > 0 ? ordered[index - 1] : undefined,
      next: index < ordered.length - 1 ? ordered[index + 1] : undefined,
    };
  }
  return null;
}

export function orderedStages(roadmap: FolderRoadmap): RoadmapStage[] {
  return [...roadmap.stages].sort((a, b) => a.order - b.order);
}

export function orderedNodes(roadmap: FolderRoadmap): RoadmapNode[] {
  const stageOrder = new Map(
    orderedStages(roadmap).map((s, idx) => [s.id, idx]),
  );
  return [...roadmap.nodes].sort((a, b) => {
    const sa = stageOrder.get(a.stageId) ?? 999;
    const sb = stageOrder.get(b.stageId) ?? 999;
    return sa - sb || a.order - b.order;
  });
}

export function synthesizeClustersForStage(
  stage: RoadmapStage,
  stageNodes: RoadmapNode[],
): { clusters: RoadmapCluster[]; assignments: Map<string, string> } {
  const assignments = new Map<string, string>();
  if (!stageNodes.length) {
    const solo: RoadmapCluster = {
      id: `${stage.id}-c1`,
      stageId: stage.id,
      order: 1,
      title: stage.title,
      folderName: `01 ${stage.title}`,
      summary: stage.summary,
    };
    return { clusters: [solo], assignments };
  }

  // Small stage (<= 5 papers): keep a single crisp sub-topic unless distinct roles warrant split
  if (stageNodes.length <= 5) {
    const cid = `${stage.id}-c1`;
    for (const n of stageNodes) assignments.set(n.paperId, cid);
    return {
      clusters: [
        {
          id: cid,
          stageId: stage.id,
          order: 1,
          title: `${stage.title} · 核心论文`,
          folderName: sanitizeFolderSegment(`01 ${stage.title}`, `01 核心论文`),
          summary: stage.summary,
        },
      ],
      assignments,
    };
  }

  // Group larger stages into 2-4 coherent sub-topics by dominant concepts or academic role
  const conceptCounts = new Map<string, number>();
  for (const n of stageNodes) {
    for (const c of n.keyConcepts) {
      const key = c.trim();
      if (key.length >= 2 && !/^\d{4}$/.test(key)) {
        conceptCounts.set(key, (conceptCounts.get(key) ?? 0) + 1);
      }
    }
  }
  const targetK = stageNodes.length >= 24 ? 4 : stageNodes.length >= 12 ? 3 : 2;
  const topConcepts = [...conceptCounts.entries()]
    .filter(([, cnt]) => cnt >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, targetK - 1)
    .map(([k]) => k);

  if (topConcepts.length >= 1) {
    const buckets = new Map<string, RoadmapNode[]>();
    for (const c of topConcepts) buckets.set(c, []);
    const other: RoadmapNode[] = [];
    for (const n of stageNodes) {
      const hit = topConcepts.find((tc) =>
        n.keyConcepts.some((k) => k.trim() === tc),
      );
      if (hit) buckets.get(hit)!.push(n);
      else other.push(n);
    }
    const groups: { title: string; summary: string; items: RoadmapNode[] }[] =
      [];
    for (const [label, items] of buckets.entries()) {
      if (items.length) {
        groups.push({
          title: `${label}专项研究`,
          summary: `围绕「${label}」展开的核心算法、结构设计与实验分析。`,
          items,
        });
      }
    }
    if (other.length) {
      groups.push({
        title: `${stage.title} · 综合与前沿拓展`,
        summary: `该方向下其他关键方法、系统实践与交叉延伸研究。`,
        items: other,
      });
    }
    if (groups.length >= 2) {
      const clusters: RoadmapCluster[] = [];
      groups.forEach((g, idx) => {
        const order = idx + 1;
        const cid = `${stage.id}-c${order}`;
        clusters.push({
          id: cid,
          stageId: stage.id,
          order,
          title: g.title.slice(0, 26),
          folderName: sanitizeFolderSegment(
            `${String(order).padStart(2, "0")} ${g.title}`,
            `${String(order).padStart(2, "0")} 细分方向`,
          ),
          summary: g.summary,
        });
        for (const n of g.items) assignments.set(n.paperId, cid);
      });
      return { clusters, assignments };
    }
  }

  // Role-based fallback grouping (Foundation/Core vs Method/System vs Benchmark/App)
  const roleGroups: {
    key: string;
    title: string;
    summary: string;
    roles: Set<RoadmapRole>;
    items: RoadmapNode[];
  }[] = [
    {
      key: "found",
      title: "奠基理论与核心范式",
      summary: "该子方向中建立核心框架、综述与理论基础的代表性文献。",
      roles: new Set<RoadmapRole>(["survey", "foundation", "core"]),
      items: [],
    },
    {
      key: "method",
      title: "关键方法与算法优化",
      summary: "聚焦具体算法改进、数据结构优化与性能权衡的核心工作。",
      roles: new Set<RoadmapRole>(["method"]),
      items: [],
    },
    {
      key: "sys",
      title: "系统实现、评测与前沿应用",
      summary: "面向大规模工程落地、硬件加速、基准评测与实际场景扩展。",
      roles: new Set<RoadmapRole>(["system", "benchmark", "application"]),
      items: [],
    },
  ];
  for (const n of stageNodes) {
    const bucket = roleGroups.find((g) => g.roles.has(n.role)) ?? roleGroups[1];
    bucket.items.push(n);
  }
  const nonEmpty = roleGroups.filter((g) => g.items.length > 0);
  const clusters: RoadmapCluster[] = [];
  nonEmpty.forEach((g, idx) => {
    const order = idx + 1;
    const cid = `${stage.id}-c${order}`;
    clusters.push({
      id: cid,
      stageId: stage.id,
      order,
      title: g.title,
      folderName: sanitizeFolderSegment(
        `${String(order).padStart(2, "0")} ${g.title}`,
        `${String(order).padStart(2, "0")} 细分方向`,
      ),
      summary: g.summary,
    });
    for (const n of g.items) assignments.set(n.paperId, cid);
  });
  return { clusters, assignments };
}

export function deriveStageEdges(
  stages: RoadmapStage[],
  nodes: RoadmapNode[],
  paperEdges: RoadmapEdge[],
  provided?: HierarchyEdge[],
): HierarchyEdge[] {
  const validIds = new Set(stages.map((s) => s.id));
  const out: HierarchyEdge[] = [];
  const seen = new Set<string>();

  if (provided?.length) {
    for (const e of provided) {
      if (
        !validIds.has(e.from) ||
        !validIds.has(e.to) ||
        e.from === e.to ||
        seen.has(`${e.from}->${e.to}`)
      )
        continue;
      seen.add(`${e.from}->${e.to}`);
      out.push(e);
    }
    if (out.length) return out.slice(0, 12);
  }

  // Aggregate cross-stage paper edges into clean macro relationships
  const nodeStage = new Map(nodes.map((n) => [n.paperId, n.stageId]));
  const stageOrder = new Map(stages.map((s, i) => [s.id, i]));
  const counts = new Map<
    string,
    { from: string; to: string; count: number; rel: RoadmapRelation }
  >();
  for (const e of paperEdges) {
    const sf = nodeStage.get(e.from);
    const st = nodeStage.get(e.to);
    if (!sf || !st || sf === st) continue;
    // Prefer forward progression to keep the macro graph acyclic and readable
    const forward = (stageOrder.get(sf) ?? 0) < (stageOrder.get(st) ?? 0);
    const from = forward ? sf : st;
    const to = forward ? st : sf;
    const key = `${from}->${to}`;
    const cur = counts.get(key);
    if (cur) cur.count += 1;
    else counts.set(key, { from, to, count: 1, rel: e.relation });
  }
  const ranked = [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, Math.max(stages.length, 8));
  for (const r of ranked) {
    seen.add(`${r.from}->${r.to}`);
    out.push({
      from: r.from,
      to: r.to,
      relation: r.rel,
      label: `${r.count} 条论文关联`,
    });
  }

  // Guarantee connected progression along ordered stages if sparse
  for (let i = 0; i < stages.length - 1; i++) {
    const key = `${stages[i].id}->${stages[i + 1].id}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        from: stages[i].id,
        to: stages[i + 1].id,
        relation: i === 0 ? "prerequisite" : "extends",
        label: i === 0 ? "基础支撑" : "方向演进",
      });
    }
  }
  return out;
}

export function deriveClusterEdges(
  clusters: RoadmapCluster[],
  nodes: RoadmapNode[],
  paperEdges: RoadmapEdge[],
  provided?: HierarchyEdge[],
): HierarchyEdge[] {
  const byId = new Map(clusters.map((c) => [c.id, c]));
  const out: HierarchyEdge[] = [];
  const seen = new Set<string>();

  if (provided?.length) {
    for (const e of provided) {
      const cf = byId.get(e.from);
      const ct = byId.get(e.to);
      if (
        !cf ||
        !ct ||
        cf.id === ct.id ||
        cf.stageId !== ct.stageId ||
        seen.has(`${cf.id}->${ct.id}`)
      )
        continue;
      seen.add(`${cf.id}->${ct.id}`);
      out.push(e);
    }
  }

  // Ensure each stage's sub-topics have clean progression links
  const byStage = new Map<string, RoadmapCluster[]>();
  for (const c of clusters) {
    const arr = byStage.get(c.stageId) ?? [];
    arr.push(c);
    byStage.set(c.stageId, arr);
  }
  const nodeCluster = new Map(
    nodes.filter((n) => n.clusterId).map((n) => [n.paperId, n.clusterId!]),
  );
  for (const [, list] of byStage.entries()) {
    list.sort((a, b) => a.order - b.order);
    const hasForStage = out.some(
      (e) => byId.get(e.from)?.stageId === list[0]?.stageId,
    );
    if (hasForStage) continue;
    const localCounts = new Map<
      string,
      { from: string; to: string; count: number; rel: RoadmapRelation }
    >();
    for (const e of paperEdges) {
      const cf = nodeCluster.get(e.from);
      const ct = nodeCluster.get(e.to);
      if (!cf || !ct || cf === ct) continue;
      if (
        byId.get(cf)?.stageId !== list[0]?.stageId ||
        byId.get(ct)?.stageId !== list[0]?.stageId
      )
        continue;
      const forward = (byId.get(cf)?.order ?? 0) < (byId.get(ct)?.order ?? 0);
      const from = forward ? cf : ct;
      const to = forward ? ct : cf;
      const key = `${from}->${to}`;
      const cur = localCounts.get(key);
      if (cur) cur.count += 1;
      else localCounts.set(key, { from, to, count: 1, rel: e.relation });
    }
    for (const r of [...localCounts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 6)) {
      if (!seen.has(`${r.from}->${r.to}`)) {
        seen.add(`${r.from}->${r.to}`);
        out.push({
          from: r.from,
          to: r.to,
          relation: r.rel,
          label: `${r.count} 条关联`,
        });
      }
    }
    for (let i = 0; i < list.length - 1; i++) {
      const key = `${list[i].id}->${list[i + 1].id}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          from: list[i].id,
          to: list[i + 1].id,
          relation: "extends",
          label: "细分演进",
        });
      }
    }
  }
  return out;
}

export function reindexRoadmap(roadmap: FolderRoadmap): FolderRoadmap {
  const stages = orderedStages(roadmap).map((s, idx) => ({
    ...s,
    order: idx + 1,
    folderName: sanitizeFolderSegment(
      s.folderName || s.title,
      `${String(idx + 1).padStart(2, "0")} 阶段`,
    ),
  }));
  const validStageIds = new Set(stages.map((s) => s.id));
  const fallbackStageId = stages[0]?.id ?? "stage-1";
  const stageRank = new Map(stages.map((s, idx) => [s.id, idx]));

  // Normalize clusters per stage (or synthesize automatically if missing)
  const rawClusters = (roadmap.clusters ?? []).filter((c) =>
    validStageIds.has(c.stageId),
  );
  const clusters: RoadmapCluster[] = [];
  const validClusterById = new Map<string, RoadmapCluster>();

  const stagedNodesTemp = roadmap.nodes.map((n) => ({
    ...n,
    stageId: validStageIds.has(n.stageId) ? n.stageId : fallbackStageId,
  }));

  const fallbackAssign = new Map<string, string>();
  for (const stage of stages) {
    const existing = rawClusters
      .filter((c) => c.stageId === stage.id)
      .sort((a, b) => a.order - b.order);
    const sNodes = stagedNodesTemp.filter((n) => n.stageId === stage.id);
    if (existing.length > 0) {
      existing.forEach((c, idx) => {
        const order = idx + 1;
        const normalized: RoadmapCluster = {
          ...c,
          stageId: stage.id,
          order,
          folderName: sanitizeFolderSegment(
            c.folderName || `${String(order).padStart(2, "0")} ${c.title}`,
            `${String(order).padStart(2, "0")} 细分方向`,
          ),
        };
        clusters.push(normalized);
        validClusterById.set(normalized.id, normalized);
      });
    } else {
      const synth = synthesizeClustersForStage(stage, sNodes);
      for (const c of synth.clusters) {
        clusters.push(c);
        validClusterById.set(c.id, c);
      }
      for (const [pid, cid] of synth.assignments.entries()) {
        fallbackAssign.set(pid, cid);
      }
    }
  }

  const firstClusterByStage = new Map<string, string>();
  const clusterRank = new Map<string, number>();
  for (const c of clusters) {
    if (!firstClusterByStage.has(c.stageId)) {
      firstClusterByStage.set(c.stageId, c.id);
    }
    clusterRank.set(c.id, c.order);
  }

  const nodes = stagedNodesTemp
    .map((n) => {
      const validCluster =
        n.clusterId && validClusterById.get(n.clusterId)?.stageId === n.stageId
          ? n.clusterId
          : (fallbackAssign.get(n.paperId) ??
            firstClusterByStage.get(n.stageId));
      return {
        ...n,
        clusterId: validCluster,
      };
    })
    .sort((a, b) => {
      const sa = stageRank.get(a.stageId) ?? 0;
      const sb = stageRank.get(b.stageId) ?? 0;
      const ca = a.clusterId ? (clusterRank.get(a.clusterId) ?? 0) : 0;
      const cb = b.clusterId ? (clusterRank.get(b.clusterId) ?? 0) : 0;
      return sa - sb || ca - cb || a.order - b.order;
    })
    .map((n, idx) => ({ ...n, order: idx + 1 }));

  const validPaperIds = new Set(nodes.map((n) => n.paperId));
  const edges = roadmap.edges.filter(
    (e) =>
      e.from !== e.to && validPaperIds.has(e.from) && validPaperIds.has(e.to),
  );

  const stageEdges = deriveStageEdges(stages, nodes, edges, roadmap.stageEdges);
  const clusterEdges = deriveClusterEdges(
    clusters,
    nodes,
    edges,
    roadmap.clusterEdges,
  );

  return {
    ...roadmap,
    stages,
    clusters,
    stageEdges,
    clusterEdges,
    nodes,
    edges,
    folderDepth: roadmap.folderDepth ?? (nodes.length >= 30 ? 2 : 1),
    updatedAt: Date.now(),
  };
}

export function normalizeRoadmap(
  raw: unknown,
  folder: string,
  papers: RoadmapPaperInput[],
  titles: Record<string, string>,
  instruction?: string,
): FolderRoadmap {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const folderShort = folder.split(" / ").pop() || folder || "文献研究";

  const rawStages = Array.isArray(data.stages) ? data.stages : [];
  const usedFolderNames = new Set<string>();
  const stages: RoadmapStage[] = [];

  for (let i = 0; i < rawStages.length && stages.length < 8; i++) {
    const item = rawStages[i] as Record<string, unknown>;
    const order = stages.length + 1;
    const prefix = String(order).padStart(2, "0");
    const title =
      String(item?.title || "")
        .trim()
        .slice(0, 60) || `阶段 ${order}`;
    let folderName = sanitizeFolderSegment(
      String(item?.folderName || title),
      `${prefix} ${title}`,
    );
    if (!/^\d{2}\s/.test(folderName)) {
      folderName = sanitizeFolderSegment(
        `${prefix} ${folderName}`,
        `${prefix} 阶段`,
      );
    }
    if (usedFolderNames.has(folderName)) {
      folderName = `${folderName} ${order}`;
    }
    usedFolderNames.add(folderName);
    const accentRaw = String(item?.accent || "") as StageAccent;
    stages.push({
      id: String(item?.id || `stage-${order}`).trim() || `stage-${order}`,
      order,
      title,
      folderName,
      summary:
        String(item?.summary || "")
          .trim()
          .slice(0, 180) || "该阶段聚焦核心研究问题与代表性工作。",
      accent: ACCENTS.includes(accentRaw)
        ? accentRaw
        : ACCENTS[(order - 1) % ACCENTS.length],
    });
  }

  if (!stages.length) {
    return buildFallbackRoadmap(folder, papers, titles, instruction);
  }

  const stageIds = new Set(stages.map((s) => s.id));
  const rawClusters = Array.isArray(data.clusters) ? data.clusters : [];
  const clusters: RoadmapCluster[] = [];
  const validClusterById = new Map<string, RoadmapCluster>();
  const clusterCountByStage = new Map<string, number>();

  for (const entry of rawClusters) {
    const item = entry as Record<string, unknown>;
    const stageId = String(item?.stageId || "").trim();
    if (!stageIds.has(stageId)) continue;
    const order = (clusterCountByStage.get(stageId) ?? 0) + 1;
    if (order > 6) continue;
    clusterCountByStage.set(stageId, order);
    const prefix = String(order).padStart(2, "0");
    const title =
      String(item?.title || "")
        .trim()
        .slice(0, 48) || `细分方向 ${order}`;
    let folderName = sanitizeFolderSegment(
      String(item?.folderName || `${prefix} ${title}`),
      `${prefix} ${title}`,
    );
    if (!/^\d{2}\s/.test(folderName)) {
      folderName = sanitizeFolderSegment(
        `${prefix} ${folderName}`,
        `${prefix} 细分方向`,
      );
    }
    const id =
      String(item?.id || `${stageId}-c${order}`).trim() ||
      `${stageId}-c${order}`;
    const cluster: RoadmapCluster = {
      id,
      stageId,
      order,
      title,
      folderName,
      summary:
        String(item?.summary || "")
          .trim()
          .slice(0, 160) || `围绕「${title}」方向的核心研究工作。`,
    };
    clusters.push(cluster);
    validClusterById.set(id, cluster);
  }

  const rawNodes = Array.isArray(data.nodes) ? data.nodes : [];
  const seenPapers = new Set<string>();
  const nodes: RoadmapNode[] = [];

  for (const entry of rawNodes) {
    const item = entry as Record<string, unknown>;
    const paperId = String(item?.paperId || "").trim();
    const paper = paperMap.get(paperId);
    if (!paper || seenPapers.has(paperId)) continue;
    seenPapers.add(paperId);

    const rawStageId = String(item?.stageId || "").trim();
    const stageId = stageIds.has(rawStageId) ? rawStageId : stages[0].id;
    const rawClusterId = String(item?.clusterId || "").trim();
    const clusterId =
      rawClusterId && validClusterById.get(rawClusterId)?.stageId === stageId
        ? rawClusterId
        : undefined;
    const roleRaw = String(item?.role || "method") as RoadmapRole;
    const priorityRaw = String(
      item?.priority || "recommended",
    ) as RoadmapPriority;
    const concepts = Array.isArray(item?.keyConcepts)
      ? item.keyConcepts
          .map((c) =>
            String(c || "")
              .trim()
              .slice(0, 24),
          )
          .filter(Boolean)
          .slice(0, 3)
      : [];

    nodes.push({
      paperId,
      stageId,
      clusterId,
      order: Number(item?.order) || nodes.length + 1,
      role: VALID_ROLES.has(roleRaw) ? roleRaw : "method",
      priority: VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : "recommended",
      headline:
        String(item?.headline || "")
          .trim()
          .slice(0, 48) ||
        (titles[paper.id] || paper.translatedTitle || paper.title).slice(0, 36),
      takeaway:
        String(item?.takeaway || "")
          .trim()
          .slice(0, 220) ||
        `${paper.venue || "论文"}${paper.year ? ` (${paper.year})` : ""}：${paper.title}`,
      keyConcepts: concepts,
    });
  }

  // Ensure 100% of papers in the folder are covered without silent omission.
  const lastStage = stages[stages.length - 1];
  for (const paper of papers) {
    if (seenPapers.has(paper.id)) continue;
    seenPapers.add(paper.id);
    nodes.push({
      paperId: paper.id,
      stageId: lastStage.id,
      order: nodes.length + 1,
      role: "application",
      priority: "optional",
      headline: (
        titles[paper.id] ||
        paper.translatedTitle ||
        paper.title
      ).slice(0, 36),
      takeaway:
        paper.abstract?.trim().slice(0, 140) ||
        `${paper.venue || "相关论文"}${paper.year ? ` (${paper.year})` : ""}，建议结合所属阶段延伸阅读。`,
      keyConcepts: [paper.venue, paper.year ? String(paper.year) : ""].filter(
        Boolean,
      ),
    });
  }

  const rawEdges = Array.isArray(data.edges) ? data.edges : [];
  const edgeKeys = new Set<string>();
  const edges: RoadmapEdge[] = [];
  for (const entry of rawEdges) {
    const item = entry as Record<string, unknown>;
    const from = String(item?.from || "").trim();
    const to = String(item?.to || "").trim();
    if (!from || !to || from === to) continue;
    if (!seenPapers.has(from) || !seenPapers.has(to)) continue;
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    const relRaw = String(item?.relation || "extends") as RoadmapRelation;
    const relation: RoadmapRelation = VALID_RELATIONS.has(relRaw)
      ? relRaw
      : "extends";
    edges.push({
      from,
      to,
      relation,
      label:
        String(item?.label || "")
          .trim()
          .slice(0, 22) || RELATION_LABELS[relation],
    });
  }

  const parseHierarchyEdges = (rawList: unknown): HierarchyEdge[] => {
    if (!Array.isArray(rawList)) return [];
    const list: HierarchyEdge[] = [];
    for (const entry of rawList) {
      const item = entry as Record<string, unknown>;
      const from = String(item?.from || "").trim();
      const to = String(item?.to || "").trim();
      if (!from || !to || from === to) continue;
      const relRaw = String(item?.relation || "extends") as RoadmapRelation;
      const relation: RoadmapRelation = VALID_RELATIONS.has(relRaw)
        ? relRaw
        : "extends";
      list.push({
        from,
        to,
        relation,
        label:
          String(item?.label || "")
            .trim()
            .slice(0, 22) || RELATION_LABELS[relation],
      });
    }
    return list;
  };

  return reindexRoadmap({
    id: crypto.randomUUID(),
    folder,
    title:
      String(data.title || "")
        .trim()
        .slice(0, 72) || `${folderShort} · 研究路线图`,
    overview:
      String(data.overview || "")
        .trim()
        .slice(0, 380) ||
      `围绕「${folderShort}」下的 ${papers.length} 篇文献，按研究演进与主题脉络整理为 ${stages.length} 个阶段。`,
    readingAdvice:
      String(data.readingAdvice || "")
        .trim()
        .slice(0, 260) ||
      "建议优先精读标注「必读」的奠基与核心节点，再沿连线深入方法改进与系统实践。",
    instruction: instruction?.trim() || undefined,
    stages,
    clusters: clusters.length ? clusters : undefined,
    stageEdges: parseHierarchyEdges(data.stageEdges),
    clusterEdges: parseHierarchyEdges(data.clusterEdges),
    nodes,
    edges,
    status: "draft",
    applyFolders: false,
    folderDepth: papers.length >= 30 ? 2 : 1,
    updatedAt: Date.now(),
  });
}

export function buildFallbackRoadmap(
  folder: string,
  papers: RoadmapPaperInput[],
  titles: Record<string, string>,
  instruction?: string,
): FolderRoadmap {
  const folderShort = folder.split(" / ").pop() || folder || "文献研究";
  const sorted = [...papers].sort(
    (a, b) =>
      (a.year || 9999) - (b.year || 9999) || a.title.localeCompare(b.title),
  );
  const count = sorted.length;
  const stageCount = count <= 2 ? 1 : count <= 5 ? 2 : count <= 10 ? 3 : 4;
  const templates: {
    title: string;
    summary: string;
    role: RoadmapRole;
    accent: StageAccent;
  }[] = [
    {
      title: "基础奠基与问题定义",
      summary: "建立核心概念、问题形式化定义与早期代表性思路。",
      role: "foundation",
      accent: "emerald",
    },
    {
      title: "核心方法与架构演进",
      summary: "聚焦关键模型架构、算法突破与理论保证。",
      role: "core",
      accent: "indigo",
    },
    {
      title: "系统实现与性能优化",
      summary: "深入工程落地、效率优化与复杂场景扩展。",
      role: "system",
      accent: "sky",
    },
    {
      title: "前沿探索与综合评测",
      summary: "关注最新趋势、跨领域应用与系统化基准对比。",
      role: "benchmark",
      accent: "amber",
    },
  ];

  const stages: RoadmapStage[] = templates
    .slice(0, stageCount)
    .map((tpl, idx) => {
      const num = String(idx + 1).padStart(2, "0");
      return {
        id: `stage-${idx + 1}`,
        order: idx + 1,
        title: tpl.title,
        folderName: `${num} ${tpl.title}`,
        summary: tpl.summary,
        accent: tpl.accent,
      };
    });

  const nodes: RoadmapNode[] = [];
  const edges: RoadmapEdge[] = [];
  const chunkSize = Math.ceil(count / stageCount);

  sorted.forEach((paper, idx) => {
    const sIdx = Math.min(stageCount - 1, Math.floor(idx / chunkSize));
    const stage = stages[sIdx];
    const tpl = templates[sIdx];
    const isSurvey = /\bsurvey\b|\breview\b|综述/i.test(paper.title);
    const isBenchmark = /\bbenchmark\b|\bevaluation\b|\bdataset\b|评测/i.test(
      paper.title,
    );
    const role: RoadmapRole = isSurvey
      ? "survey"
      : isBenchmark
        ? "benchmark"
        : tpl.role;
    const priority: RoadmapPriority =
      idx === 0 || idx === sIdx * chunkSize
        ? "must"
        : sIdx < 2
          ? "recommended"
          : "optional";

    nodes.push({
      paperId: paper.id,
      stageId: stage.id,
      order: idx + 1,
      role,
      priority,
      headline: (
        titles[paper.id] ||
        paper.translatedTitle ||
        paper.title
      ).slice(0, 38),
      takeaway:
        paper.abstract?.trim().slice(0, 130) ||
        `${paper.venue || "学术论文"}${paper.year ? ` (${paper.year})` : ""} · ${paper.authors ? paper.authors.split(",")[0] + " 等" : "点击打开精读"}`,
      keyConcepts: [
        paper.venue || "",
        paper.year ? String(paper.year) : "",
        paper.pages ? `${paper.pages} 页` : "",
      ]
        .filter(Boolean)
        .slice(0, 3),
    });

    if (idx > 0) {
      const prev = sorted[idx - 1];
      const prevStageIdx = Math.min(
        stageCount - 1,
        Math.floor((idx - 1) / chunkSize),
      );
      if (prevStageIdx !== sIdx) {
        edges.push({
          from: prev.id,
          to: paper.id,
          relation: "prerequisite",
          label: "进入下一阶段",
        });
      } else if (idx % 2 === 1) {
        edges.push({
          from: prev.id,
          to: paper.id,
          relation: "extends",
          label: "同阶段进阶",
        });
      }
    }
  });

  return reindexRoadmap({
    id: crypto.randomUUID(),
    folder,
    title: `${folderShort} · 研究路线图`,
    overview: `已基于发表脉络与主题特征，将「${folderShort}」中的 ${count} 篇论文整理为 ${stageCount} 个递进阶段。你可以在审阅模式下自由微调阶段、顺序与子文件夹名称。`,
    readingAdvice:
      "建议先按阶段顺序精读标有「必读」的论文，再结合右侧阅读助手梳理方法差异。",
    instruction: instruction?.trim() || undefined,
    stages,
    nodes,
    edges,
    status: "draft",
    applyFolders: false,
    updatedAt: Date.now(),
  });
}

export type ReorganizationPlan = {
  newFolders: string[];
  moves: {
    paperId: string;
    title: string;
    from: string;
    to: string;
    changed: boolean;
  }[];
  changedCount: number;
};

export function computeReorganizationPlan(
  roadmap: FolderRoadmap,
  papers: RoadmapPaperInput[],
): ReorganizationPlan {
  const stageById = new Map(roadmap.stages.map((s) => [s.id, s]));
  const clusterById = new Map((roadmap.clusters ?? []).map((c) => [c.id, c]));
  const paperById = new Map(papers.map((p) => [p.id, p]));
  const useTwoLevels =
    roadmap.folderDepth === 2 && (roadmap.clusters?.length ?? 0) > 0;

  const folderSet = new Set<string>();
  for (const s of orderedStages(roadmap)) {
    folderSet.add(stageFolderPath(roadmap.folder, s));
    if (useTwoLevels) {
      const stageClusters = orderedClusters(roadmap, s.id);
      if (stageClusters.length > 1) {
        for (const c of stageClusters) {
          folderSet.add(clusterFolderPath(roadmap.folder, s, c));
        }
      }
    }
  }

  const moves: ReorganizationPlan["moves"] = [];
  for (const node of orderedNodes(roadmap)) {
    const paper = paperById.get(node.paperId);
    const stage = stageById.get(node.stageId);
    if (!paper || !stage) continue;
    const stageClusters = orderedClusters(roadmap, stage.id);
    const cluster = node.clusterId
      ? clusterById.get(node.clusterId)
      : undefined;
    const to =
      useTwoLevels && cluster && stageClusters.length > 1
        ? clusterFolderPath(roadmap.folder, stage, cluster)
        : stageFolderPath(roadmap.folder, stage);
    folderSet.add(to);
    moves.push({
      paperId: paper.id,
      title: paper.title,
      from: paper.folder || "未分类",
      to,
      changed: paper.folder !== to,
    });
  }

  return {
    newFolders: [...folderSet],
    moves,
    changedCount: moves.filter((m) => m.changed).length,
  };
}

export function roadmapToMarkdown(
  roadmap: FolderRoadmap,
  papers: RoadmapPaperInput[],
  titles: Record<string, string>,
): string {
  const paperById = new Map(papers.map((p) => [p.id, p]));
  const lines: string[] = [
    `# ${roadmap.title}`,
    "",
    `> 绑定文件夹：\`${roadmap.folder}\``,
    "",
    roadmap.overview,
    "",
    `**阅读建议**：${roadmap.readingAdvice}`,
    "",
  ];

  for (const stage of orderedStages(roadmap)) {
    const targetPath = stageFolderPath(roadmap.folder, stage);
    lines.push(`## ${stage.order}. ${stage.title}`);
    lines.push(`- 目标子文件夹：\`${targetPath}\``);
    lines.push(`- 阶段主线：${stage.summary}`);
    lines.push("");
    const stageNodes = orderedNodes(roadmap).filter(
      (n) => n.stageId === stage.id,
    );
    for (const node of stageNodes) {
      const p = paperById.get(node.paperId);
      const zh = titles[node.paperId] || p?.translatedTitle || "";
      const meta = [p?.venue, p?.year || ""].filter(Boolean).join(" ");
      lines.push(
        `### #${String(node.order).padStart(2, "0")} [${PRIORITY_LABELS[node.priority]} · ${ROLE_LABELS[node.role]}] ${p?.title || node.headline}`,
      );
      if (zh) lines.push(`- 译名：${zh}`);
      if (meta) lines.push(`- 来源：${meta}`);
      lines.push(`- 核心要点：${node.takeaway}`);
      if (node.keyConcepts.length) {
        lines.push(`- 关键词：${node.keyConcepts.join(" · ")}`);
      }
      lines.push("");
    }
  }

  if (roadmap.edges.length) {
    lines.push("## 论文关联脉络");
    for (const edge of roadmap.edges) {
      const a = roadmap.nodes.find((n) => n.paperId === edge.from);
      const b = roadmap.nodes.find((n) => n.paperId === edge.to);
      if (!a || !b) continue;
      lines.push(
        `- #${String(a.order).padStart(2, "0")} ${a.headline} —[${RELATION_LABELS[edge.relation]}：${edge.label}]→ #${String(b.order).padStart(2, "0")} ${b.headline}`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}
