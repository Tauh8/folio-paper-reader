import type {
  LibraryState,
  Paper,
  ReadingStatus,
  SmartTagView,
} from "./data.ts";

export const TAG_PALETTE = [
  "#0d7a62",
  "#2f67c9",
  "#7b55c7",
  "#c67128",
  "#c54b58",
  "#188296",
  "#5a6b7d",
  "#8c6d1f",
] as const;

export const READING_STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: "未读",
  reading: "在读",
  done: "已读",
};

export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 32).trim();
}

export function tagColor(state: LibraryState, name: string): string {
  const saved = state.tagColors?.[name];
  if (saved) return saved;
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return TAG_PALETTE[Math.abs(hash) % TAG_PALETTE.length];
}

export function paperTags(state: LibraryState, paperId: string): string[] {
  return state.tags?.[paperId] ?? [];
}

export function addPaperTags(
  state: LibraryState,
  paperIds: string[],
  rawTags: string[],
): LibraryState {
  const clean = Array.from(new Set(rawTags.map(normalizeTag).filter(Boolean)));
  if (!clean.length || !paperIds.length) return state;
  const nextTags: Record<string, string[]> = { ...(state.tags ?? {}) };
  const nextColors: Record<string, string> = { ...(state.tagColors ?? {}) };
  for (const tag of clean) {
    if (!nextColors[tag]) nextColors[tag] = tagColor(state, tag);
  }
  let changed = false;
  for (const pid of paperIds) {
    const existing = nextTags[pid] ?? [];
    const merged = Array.from(new Set([...existing, ...clean]));
    if (merged.length !== existing.length) {
      nextTags[pid] = merged;
      changed = true;
    }
  }
  if (!changed) return state;
  return { ...state, tags: nextTags, tagColors: nextColors };
}

export function removePaperTag(
  state: LibraryState,
  paperIds: string[],
  tag: string,
): LibraryState {
  if (!state.tags || !paperIds.length) return state;
  const nextTags: Record<string, string[]> = { ...state.tags };
  let changed = false;
  for (const pid of paperIds) {
    const existing = nextTags[pid];
    if (!existing || !existing.includes(tag)) continue;
    const filtered = existing.filter((t) => t !== tag);
    if (filtered.length) nextTags[pid] = filtered;
    else delete nextTags[pid];
    changed = true;
  }
  return changed ? { ...state, tags: nextTags } : state;
}

export function setTagColor(
  state: LibraryState,
  tag: string,
  color: string,
): LibraryState {
  return {
    ...state,
    tagColors: { ...(state.tagColors ?? {}), [tag]: color },
  };
}

export function allTagsWithCounts(
  state: LibraryState,
  papers: Paper[],
): { name: string; count: number; color: string }[] {
  const counts = new Map<string, number>();
  for (const p of papers) {
    for (const t of state.tags?.[p.id] ?? []) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([name, count]) => ({
      name,
      count,
      color: tagColor(state, name),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

export function addSmartTagView(
  state: LibraryState,
  name: string,
  rawTags: string[],
): LibraryState {
  const cleanName = name.trim().slice(0, 32);
  const tags = Array.from(new Set(rawTags.map(normalizeTag).filter(Boolean)));
  if (!cleanName || !tags.length) return state;
  const existing = state.smartTagViews ?? [];
  const view: SmartTagView = {
    id: `stv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    tags,
  };
  return { ...state, smartTagViews: [...existing, view] };
}

export function removeSmartTagView(
  state: LibraryState,
  id: string,
): LibraryState {
  const existing = state.smartTagViews ?? [];
  const next = existing.filter((v) => v.id !== id);
  if (next.length === existing.length) return state;
  return { ...state, smartTagViews: next };
}

export function matchesSmartTagView(
  state: LibraryState,
  paperId: string,
  smartView: SmartTagView,
): boolean {
  if (!smartView.tags.length) return false;
  const set = new Set(state.tags?.[paperId] ?? []);
  return smartView.tags.every((t) => set.has(t));
}

export function effectiveReadingStatus(
  state: LibraryState,
  paperId: string,
): ReadingStatus {
  const explicit = state.readingStatus?.[paperId];
  if (explicit) return explicit;
  return state.visits[paperId] ? "reading" : "unread";
}

export function setReadingStatus(
  state: LibraryState,
  paperIds: string[],
  status: ReadingStatus,
): LibraryState {
  if (!paperIds.length) return state;
  const next: Record<string, ReadingStatus> = {
    ...(state.readingStatus ?? {}),
  };
  for (const pid of paperIds) {
    next[pid] = status;
  }
  return { ...state, readingStatus: next };
}

export function setPaperRemark(
  state: LibraryState,
  paperId: string,
  remark: string,
): LibraryState {
  const trimmed = remark.trim();
  const next: Record<string, string> = { ...(state.remarks ?? {}) };
  if (trimmed) next[paperId] = trimmed;
  else delete next[paperId];
  return { ...state, remarks: next };
}

/**
 * Bidirectional manual paper relations.
 */
export function relatedPaperIds(
  state: LibraryState,
  paperId: string,
  validIds?: Set<string>,
): string[] {
  const list = state.relations?.[paperId] ?? [];
  const unique = new Set<string>();
  for (const other of list) {
    if (other === paperId) continue;
    if (validIds && !validIds.has(other)) continue;
    unique.add(other);
  }
  // Also tolerate asymmetric legacy entries by checking reverse edges
  if (state.relations) {
    for (const [k, neighbors] of Object.entries(state.relations)) {
      if (k === paperId) continue;
      if (validIds && !validIds.has(k)) continue;
      if (neighbors.includes(paperId)) unique.add(k);
    }
  }
  return Array.from(unique);
}

export function linkPapers(
  state: LibraryState,
  a: string,
  b: string,
): LibraryState {
  if (!a || !b || a === b) return state;
  const prev = state.relations ?? {};
  const listA = prev[a] ?? [];
  const listB = prev[b] ?? [];
  if (listA.includes(b) && listB.includes(a)) return state;
  return {
    ...state,
    relations: {
      ...prev,
      [a]: Array.from(new Set([...listA, b])),
      [b]: Array.from(new Set([...listB, a])),
    },
  };
}

export function unlinkPapers(
  state: LibraryState,
  a: string,
  b: string,
): LibraryState {
  if (!a || !b || !state.relations) return state;
  const next: Record<string, string[]> = { ...state.relations };
  let changed = false;
  for (const [src, dst] of [
    [a, b],
    [b, a],
  ] as const) {
    const list = next[src];
    if (!list || !list.includes(dst)) continue;
    const kept = list.filter((x) => x !== dst);
    if (kept.length) next[src] = kept;
    else delete next[src];
    changed = true;
  }
  return changed ? { ...state, relations: next } : state;
}

/**
 * Split authors into clean full names (exact-name matching for relation graph).
 */
export function splitAuthors(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const parts = raw
    .replace(/\bet\s+al\.?/gi, "")
    .replace(/\s+(?:and|&)\s+/gi, ",")
    .split(/[,;、\n]+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(
      (s) => s.length >= 2 && !/^(?:et\s*al\.?|等|未知|未注明)$/i.test(s),
    );
  return Array.from(new Set(parts));
}

type VenueCanonical = {
  short: string;
  queryName: string;
  aliases: string[];
};

const VENUE_CATALOG: VenueCanonical[] = [
  {
    short: "NeurIPS",
    queryName: "Advances in Neural Information Processing Systems",
    aliases: [
      "neurips",
      "nips",
      "neural information processing systems",
      "advances in neural information processing systems",
    ],
  },
  {
    short: "ICML",
    queryName: "International Conference on Machine Learning",
    aliases: ["icml", "international conference on machine learning"],
  },
  {
    short: "ICLR",
    queryName: "International Conference on Learning Representations",
    aliases: ["iclr", "international conference on learning representations"],
  },
  {
    short: "CVPR",
    queryName: "IEEE/CVF Conference on Computer Vision and Pattern Recognition",
    aliases: [
      "cvpr",
      "computer vision and pattern recognition",
      "ieee conference on computer vision and pattern recognition",
      "ieee/cvf conference on computer vision and pattern recognition",
    ],
  },
  {
    short: "ICCV",
    queryName: "IEEE/CVF International Conference on Computer Vision",
    aliases: [
      "iccv",
      "international conference on computer vision",
      "ieee international conference on computer vision",
    ],
  },
  {
    short: "ECCV",
    queryName: "European Conference on Computer Vision",
    aliases: ["eccv", "european conference on computer vision"],
  },
  {
    short: "ACL",
    queryName:
      "Annual Meeting of the Association for Computational Linguistics",
    aliases: [
      "acl",
      "association for computational linguistics",
      "annual meeting of the association for computational linguistics",
    ],
  },
  {
    short: "EMNLP",
    queryName: "Conference on Empirical Methods in Natural Language Processing",
    aliases: [
      "emnlp",
      "empirical methods in natural language processing",
      "conference on empirical methods in natural language processing",
    ],
  },
  {
    short: "NAACL",
    queryName:
      "Conference of the North American Chapter of the Association for Computational Linguistics",
    aliases: ["naacl", "naacl-hlt", "naacl hlt"],
  },
  {
    short: "AAAI",
    queryName: "AAAI Conference on Artificial Intelligence",
    aliases: ["aaai", "aaai conference on artificial intelligence"],
  },
  {
    short: "IJCAI",
    queryName: "International Joint Conference on Artificial Intelligence",
    aliases: [
      "ijcai",
      "international joint conference on artificial intelligence",
    ],
  },
  {
    short: "SIGIR",
    queryName:
      "International ACM SIGIR Conference on Research and Development in Information Retrieval",
    aliases: ["sigir", "acm sigir"],
  },
  {
    short: "KDD",
    queryName: "ACM SIGKDD Conference on Knowledge Discovery and Data Mining",
    aliases: ["kdd", "sigkdd", "acm sigkdd"],
  },
  {
    short: "WWW",
    queryName: "The Web Conference",
    aliases: ["www", "the web conference", "world wide web"],
  },
  {
    short: "SIGMOD",
    queryName: "ACM SIGMOD International Conference on Management of Data",
    aliases: [
      "sigmod",
      "acm sigmod",
      "international conference on management of data",
    ],
  },
  {
    short: "VLDB",
    queryName: "Proceedings of the VLDB Endowment",
    aliases: ["vldb", "pvldb", "proceedings of the vldb endowment"],
  },
  {
    short: "ICDE",
    queryName: "IEEE International Conference on Data Engineering",
    aliases: ["icde", "international conference on data engineering"],
  },
  {
    short: "OSDI",
    queryName:
      "USENIX Symposium on Operating Systems Design and Implementation",
    aliases: ["osdi", "operating systems design and implementation"],
  },
  {
    short: "SOSP",
    queryName: "ACM Symposium on Operating Systems Principles",
    aliases: ["sosp", "symposium on operating systems principles"],
  },
  {
    short: "NSDI",
    queryName:
      "USENIX Symposium on Networked Systems Design and Implementation",
    aliases: ["nsdi"],
  },
  {
    short: "SIGCOMM",
    queryName: "ACM SIGCOMM",
    aliases: ["sigcomm", "acm sigcomm"],
  },
  {
    short: "ICRA",
    queryName: "IEEE International Conference on Robotics and Automation",
    aliases: ["icra", "robotics and automation"],
  },
  {
    short: "IROS",
    queryName:
      "IEEE/RSJ International Conference on Intelligent Robots and Systems",
    aliases: ["iros", "intelligent robots and systems"],
  },
  {
    short: "RSS",
    queryName: "Robotics: Science and Systems",
    aliases: ["rss", "robotics science and systems"],
  },
  {
    short: "CoRL",
    queryName: "Conference on Robot Learning",
    aliases: ["corl", "conference on robot learning"],
  },
  {
    short: "CHI",
    queryName: "CHI Conference on Human Factors in Computing Systems",
    aliases: ["chi", "human factors in computing systems"],
  },
  {
    short: "SIGGRAPH",
    queryName: "ACM Transactions on Graphics",
    aliases: ["siggraph", "tog", "acm transactions on graphics"],
  },
  {
    short: "TPAMI",
    queryName: "IEEE Transactions on Pattern Analysis and Machine Intelligence",
    aliases: [
      "tpami",
      "pami",
      "ieee tpami",
      "ieee transactions on pattern analysis and machine intelligence",
    ],
  },
  {
    short: "IJCV",
    queryName: "International Journal of Computer Vision",
    aliases: ["ijcv", "international journal of computer vision"],
  },
  {
    short: "JMLR",
    queryName: "Journal of Machine Learning Research",
    aliases: ["jmlr", "journal of machine learning research"],
  },
  {
    short: "TACL",
    queryName: "Transactions of the Association for Computational Linguistics",
    aliases: [
      "tacl",
      "transactions of the association for computational linguistics",
    ],
  },
  {
    short: "Nature",
    queryName: "Nature",
    aliases: ["nature"],
  },
  {
    short: "Science",
    queryName: "Science",
    aliases: ["science"],
  },
  {
    short: "Cell",
    queryName: "Cell",
    aliases: ["cell"],
  },
  {
    short: "arXiv",
    queryName: "arXiv",
    aliases: ["arxiv", "arxiv preprint", "corr"],
  },
];

const VENUE_LOOKUP = new Map<string, VenueCanonical>();
for (const entry of VENUE_CATALOG) {
  VENUE_LOOKUP.set(entry.short.toLowerCase(), entry);
  for (const a of entry.aliases) {
    VENUE_LOOKUP.set(a.toLowerCase(), entry);
  }
}

export type NormalizedVenue = {
  /** Normalized canonical grouping key (lowercase) */
  key: string;
  /** Short readable display label (e.g., "NeurIPS", "CVPR", "Nature") */
  display: string;
  /** Best query string for EasyScholar lookup */
  queryName: string;
  /** True for preprints like arXiv where journal ranking doesn't apply */
  isPreprint: boolean;
};

/**
 * Strip years/proceedings boilerplate and normalize a venue string for both
 * Relation Graph grouping and EasyScholar queries.
 */
export function normalizeVenue(raw: string): NormalizedVenue | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  let cleaned = trimmed
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/['’]\d{2}\b/g, " ")
    .replace(/^proceedings\s+of\s+(?:the\s+)?/i, "")
    .replace(/^(?:in\s+)?proc\.?\s+(?:of\s+)?/i, "")
    .replace(/\b(?:findings\s+of|workshops?\s+at)\s+/i, "")
    .replace(/[()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) cleaned = trimmed;

  const lower = cleaned.toLowerCase();
  const direct = VENUE_LOOKUP.get(lower);
  if (direct) {
    return {
      key: direct.short.toLowerCase(),
      display: direct.short,
      queryName: direct.queryName,
      isPreprint: direct.short === "arXiv",
    };
  }
  // Check if any known acronym appears as a standalone token (e.g., "ACM SIGMOD '24")
  for (const entry of VENUE_CATALOG) {
    for (const alias of entry.aliases) {
      if (alias.length >= 3 && lower.includes(alias)) {
        const re = new RegExp(
          `(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`,
          "i",
        );
        if (re.test(lower)) {
          return {
            key: entry.short.toLowerCase(),
            display: entry.short,
            queryName: entry.queryName,
            isPreprint: entry.short === "arXiv",
          };
        }
      }
    }
  }
  return {
    key: lower,
    display: cleaned,
    queryName: cleaned,
    isPreprint: /arxiv|biorxiv|medrxiv|ssrn|preprint/i.test(lower),
  };
}

/* ------------------------------------------------------------------ */
/* Relation Graph Model                                                */
/* ------------------------------------------------------------------ */

export type GraphNodeKind = "paper" | "author" | "venue";
export type GraphEdgeKind = "author" | "venue" | "manual";

export type GraphNode = {
  id: string;
  kind: GraphNodeKind;
  label: string;
  sublabel?: string;
  paperId?: string;
  degree: number;
};

export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  kind: GraphEdgeKind;
};

export type RelationGraphData = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: {
    papers: number;
    totalPapers: number;
    isolatedHidden: number;
    authors: number;
    venues: number;
    manualLinks: number;
  };
};

export function recommendedAuthorThreshold(paperCount: number): number {
  if (paperCount >= 1800) return 4;
  if (paperCount >= 500) return 3;
  return 2;
}

export function buildRelationGraph(
  papers: Paper[],
  state: LibraryState,
  options: {
    showAuthors: boolean;
    showVenues: boolean;
    showManual: boolean;
    minAuthorPapers?: number;
    minVenuePapers?: number;
    hideIsolated?: boolean;
    focusNodeId?: string;
    focusHops?: 1 | 2;
  },
): RelationGraphData {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeMap = new Map<string, GraphNode>();
  const paperIds = new Set(papers.map((p) => p.id));
  const minAuthor = Math.max(2, options.minAuthorPapers ?? 2);
  const minVenue = Math.max(2, options.minVenuePapers ?? 2);

  for (const p of papers) {
    const id = `paper:${p.id}`;
    const node: GraphNode = {
      id,
      kind: "paper",
      label: p.title,
      sublabel: [p.venue, p.year || ""].filter(Boolean).join(" · "),
      paperId: p.id,
      degree: 0,
    };
    nodes.push(node);
    nodeMap.set(id, node);
  }

  // 1. Shared exact full authors (only connect authors appearing in >= minAuthor papers)
  let authorHubCount = 0;
  if (options.showAuthors) {
    const authorToPapers = new Map<string, string[]>();
    for (const p of papers) {
      for (const author of splitAuthors(p.authors)) {
        let list = authorToPapers.get(author);
        if (!list) {
          list = [];
          authorToPapers.set(author, list);
        }
        list.push(p.id);
      }
    }
    for (const [author, pids] of authorToPapers.entries()) {
      if (pids.length < minAuthor) continue;
      const uniquePids = Array.from(new Set(pids));
      if (uniquePids.length < minAuthor) continue;
      const authorId = `author:${author}`;
      const authorNode: GraphNode = {
        id: authorId,
        kind: "author",
        label: author,
        sublabel: `${uniquePids.length} 篇共同文献`,
        degree: 0,
      };
      nodes.push(authorNode);
      nodeMap.set(authorId, authorNode);
      authorHubCount += 1;
      for (const pid of uniquePids) {
        const pNode = nodeMap.get(`paper:${pid}`);
        if (!pNode) continue;
        edges.push({
          id: `e:author:${author}:${pid}`,
          source: authorId,
          target: pNode.id,
          kind: "author",
        });
        authorNode.degree += 1;
        pNode.degree += 1;
      }
    }
  }

  // 2. Shared normalized venues (connect venues appearing in >= minVenue papers)
  let venueHubCount = 0;
  if (options.showVenues) {
    const venueToPapers = new Map<
      string,
      { display: string; pids: string[] }
    >();
    for (const p of papers) {
      const nv = normalizeVenue(p.venue);
      if (!nv) continue;
      let bucket = venueToPapers.get(nv.key);
      if (!bucket) {
        bucket = { display: nv.display, pids: [] };
        venueToPapers.set(nv.key, bucket);
      }
      bucket.pids.push(p.id);
    }
    for (const [key, bucket] of venueToPapers.entries()) {
      if (bucket.pids.length < minVenue) continue;
      const uniquePids = Array.from(new Set(bucket.pids));
      if (uniquePids.length < minVenue) continue;
      const venueId = `venue:${key}`;
      const venueNode: GraphNode = {
        id: venueId,
        kind: "venue",
        label: bucket.display,
        sublabel: `${uniquePids.length} 篇同出处文献`,
        degree: 0,
      };
      nodes.push(venueNode);
      nodeMap.set(venueId, venueNode);
      venueHubCount += 1;
      for (const pid of uniquePids) {
        const pNode = nodeMap.get(`paper:${pid}`);
        if (!pNode) continue;
        edges.push({
          id: `e:venue:${key}:${pid}`,
          source: venueId,
          target: pNode.id,
          kind: "venue",
        });
        venueNode.degree += 1;
        pNode.degree += 1;
      }
    }
  }

  // 3. Manual bidirectional paper-to-paper relations in single O(E) pass
  let manualEdgeCount = 0;
  if (options.showManual && state.relations) {
    const seenPairs = new Set<string>();
    for (const [srcId, targets] of Object.entries(state.relations)) {
      if (!paperIds.has(srcId)) continue;
      const aNode = nodeMap.get(`paper:${srcId}`);
      if (!aNode) continue;
      for (const other of targets) {
        if (other === srcId || !paperIds.has(other)) continue;
        const pairKey =
          srcId < other ? `${srcId}\0${other}` : `${other}\0${srcId}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        const bNode = nodeMap.get(`paper:${other}`);
        if (!bNode) continue;
        edges.push({
          id: `e:manual:${pairKey}`,
          source: aNode.id,
          target: bNode.id,
          kind: "manual",
        });
        aNode.degree += 1;
        bNode.degree += 1;
        manualEdgeCount += 1;
      }
    }
  }

  // 4. Optional local Ego-Graph drill-down (1-hop or 2-hop neighborhood)
  let finalNodes = nodes;
  let finalEdges = edges;
  if (options.focusNodeId && nodeMap.has(options.focusNodeId)) {
    const hops = options.focusHops ?? 1;
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      let a = adj.get(e.source);
      if (!a) {
        a = [];
        adj.set(e.source, a);
      }
      a.push(e.target);
      let b = adj.get(e.target);
      if (!b) {
        b = [];
        adj.set(e.target, b);
      }
      b.push(e.source);
    }
    const keep = new Set<string>([options.focusNodeId]);
    let frontier = [options.focusNodeId];
    for (let h = 0; h < hops; h++) {
      const next: string[] = [];
      for (const cur of frontier) {
        const neighbors = adj.get(cur);
        if (!neighbors) continue;
        for (const nid of neighbors) {
          if (keep.has(nid)) continue;
          keep.add(nid);
          // Cap 2nd-hop expansion through mega-hubs so ego-graphs stay razor clear
          if (h === 0 || (nodeMap.get(nid)?.degree ?? 0) <= 40) {
            next.push(nid);
          }
        }
      }
      frontier = next;
    }
    finalNodes = nodes.filter((n) => keep.has(n.id));
    finalEdges = edges.filter((e) => keep.has(e.source) && keep.has(e.target));
  }

  // 5. Optional hide isolated papers (degree === 0) so large libraries stay crisp
  let isolatedHidden = 0;
  if (options.hideIsolated && !options.focusNodeId) {
    const filtered: GraphNode[] = [];
    for (const n of finalNodes) {
      if (n.kind === "paper" && n.degree === 0) {
        isolatedHidden += 1;
        continue;
      }
      filtered.push(n);
    }
    // If every single paper is isolated (no links yet), keep papers visible so the canvas isn't blank
    if (filtered.length > 0) {
      finalNodes = filtered;
    } else {
      isolatedHidden = 0;
    }
  }

  let visiblePapers = 0;
  let visibleAuthors = 0;
  let visibleVenues = 0;
  let visibleManual = 0;
  for (const n of finalNodes) {
    if (n.kind === "paper") visiblePapers += 1;
    else if (n.kind === "author") visibleAuthors += 1;
    else visibleVenues += 1;
  }
  for (const e of finalEdges) {
    if (e.kind === "manual") visibleManual += 1;
  }

  return {
    nodes: finalNodes,
    edges: finalEdges,
    stats: {
      papers: visiblePapers,
      totalPapers: papers.length,
      isolatedHidden,
      authors:
        options.focusNodeId || options.hideIsolated
          ? visibleAuthors
          : authorHubCount,
      venues:
        options.focusNodeId || options.hideIsolated
          ? visibleVenues
          : venueHubCount,
      manualLinks: options.focusNodeId ? visibleManual : manualEdgeCount,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Customizable Table Columns                                          */
/* ------------------------------------------------------------------ */

export type TableColumnId =
  | "title"
  | "translatedTitle"
  | "authors"
  | "year"
  | "venue"
  | "scholar"
  | "tags"
  | "status"
  | "relations"
  | "kind"
  | "folder"
  | "pages"
  | "remark";

export type TableColumnSpec = {
  id: TableColumnId;
  label: string;
  width: string;
  minPx: number;
  sortable?: boolean;
  locked?: boolean;
  defaultVisible: boolean;
};

export const TABLE_COLUMNS: TableColumnSpec[] = [
  {
    id: "title",
    label: "原文标题",
    width: "minmax(0, 1.55fr)",
    minPx: 210,
    sortable: true,
    locked: true,
    defaultVisible: true,
  },
  {
    id: "translatedTitle",
    label: "译文标题",
    width: "minmax(0, 1.2fr)",
    minPx: 165,
    defaultVisible: true,
  },
  {
    id: "authors",
    label: "作者",
    width: "minmax(0, 0.85fr)",
    minPx: 110,
    sortable: true,
    defaultVisible: false,
  },
  {
    id: "venue",
    label: "出处",
    width: "minmax(0, 0.72fr)",
    minPx: 96,
    sortable: true,
    defaultVisible: false,
  },
  {
    id: "scholar",
    label: "期刊指标",
    width: "minmax(74px, 0.68fr)",
    minPx: 112,
    sortable: true,
    defaultVisible: true,
  },
  {
    id: "year",
    label: "年份",
    width: "56px",
    minPx: 58,
    sortable: true,
    defaultVisible: false,
  },
  {
    id: "tags",
    label: "标签",
    width: "minmax(82px, 0.78fr)",
    minPx: 124,
    defaultVisible: true,
  },
  {
    id: "status",
    label: "阅读状态",
    width: "66px",
    minPx: 72,
    sortable: true,
    defaultVisible: true,
  },
  {
    id: "relations",
    label: "关联",
    width: "70px",
    minPx: 72,
    sortable: true,
    defaultVisible: false,
  },
  {
    id: "kind",
    label: "类目",
    width: "82px",
    minPx: 84,
    defaultVisible: false,
  },
  {
    id: "folder",
    label: "文件夹",
    width: "minmax(64px, 0.55fr)",
    minPx: 94,
    defaultVisible: true,
  },
  {
    id: "pages",
    label: "页数",
    width: "60px",
    minPx: 62,
    sortable: true,
    defaultVisible: false,
  },
  {
    id: "remark",
    label: "备注",
    width: "minmax(0, 0.95fr)",
    minPx: 140,
    defaultVisible: false,
  },
];

export const TABLE_COLUMN_MAP = new Map(TABLE_COLUMNS.map((c) => [c.id, c]));

export type TableColumnPrefs = {
  order: TableColumnId[];
  hidden: TableColumnId[];
  bilingualTitle: boolean;
};

export const DEFAULT_TABLE_COLUMN_PREFS: TableColumnPrefs = {
  order: TABLE_COLUMNS.map((c) => c.id),
  hidden: TABLE_COLUMNS.filter((c) => !c.defaultVisible).map((c) => c.id),
  bilingualTitle: false,
};

export function normalizeTableColumnPrefs(
  raw?: Partial<TableColumnPrefs> | null,
): TableColumnPrefs {
  const valid = new Set(TABLE_COLUMNS.map((c) => c.id));
  const seen = new Set<TableColumnId>();
  const order: TableColumnId[] = [];
  for (const id of raw?.order ?? DEFAULT_TABLE_COLUMN_PREFS.order) {
    if (valid.has(id) && !seen.has(id)) {
      order.push(id);
      seen.add(id);
    }
  }
  for (const col of TABLE_COLUMNS) {
    if (!seen.has(col.id)) order.push(col.id);
  }
  const hiddenSet = new Set<TableColumnId>();
  for (const id of raw?.hidden ?? DEFAULT_TABLE_COLUMN_PREFS.hidden) {
    if (valid.has(id) && id !== "title") hiddenSet.add(id);
  }
  return {
    order,
    hidden: Array.from(hiddenSet),
    bilingualTitle: Boolean(raw?.bilingualTitle),
  };
}

export function visibleTableColumns(
  prefs: TableColumnPrefs,
): TableColumnSpec[] {
  const hidden = new Set(prefs.hidden);
  return prefs.order
    .filter((id) => id === "title" || !hidden.has(id))
    .map((id) => TABLE_COLUMN_MAP.get(id)!)
    .filter(Boolean);
}

export function moveTableColumn(
  prefs: TableColumnPrefs,
  id: TableColumnId,
  direction: -1 | 1,
): TableColumnPrefs {
  const idx = prefs.order.indexOf(id);
  const nextIdx = idx + direction;
  if (idx < 0 || nextIdx < 0 || nextIdx >= prefs.order.length) return prefs;
  const order = [...prefs.order];
  const [item] = order.splice(idx, 1);
  order.splice(nextIdx, 0, item);
  return { ...prefs, order };
}

export function toggleTableColumn(
  prefs: TableColumnPrefs,
  id: TableColumnId,
): TableColumnPrefs {
  if (id === "title") return prefs;
  const hidden = prefs.hidden.includes(id)
    ? prefs.hidden.filter((x) => x !== id)
    : [...prefs.hidden, id];
  return { ...prefs, hidden };
}
