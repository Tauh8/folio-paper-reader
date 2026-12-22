export type Outline = { title: string; page: number; level: number };
export type Paper = {
  id: string;
  title: string;
  authors: string;
  venue: string;
  year: number;
  pages: number;
  sourceUrl: string;
  pdfUrl: string;
  availability?: "local" | "reference";
  proceedingsUrl?: string;
  folder: string;
  outline: Outline[];
  sha256?: string;
  translatedTitle?: string;
  abstract?: string;
  doi?: string;
  kind?: string;
  license?: string;
  licenseUrl?: string;
};
export type Catalog = { papers: Paper[]; folders: string[] };
export const defaultFolders = ["自然语言处理", "计算机视觉", "机器学习"];
export type ReadingStatus = "unread" | "reading" | "done";
export type SmartTagView = {
  id: string;
  name: string;
  tags: string[];
};
export type LibraryState = {
  added: Paper[];
  removed: string[];
  folders: string[];
  hiddenFolders?: string[];
  // Catalogue location observed when a local move was applied. A later external
  // move supersedes that override without discarding the user's other edits.
  moveOrigins?: Record<string, string>;
  moved: Record<string, string>;
  stars: string[];
  visits: Record<string, { page: number; time: number; high?: number }>;
  metadata?: Record<string, Partial<Paper>>;
  tags?: Record<string, string[]>;
  tagColors?: Record<string, string>;
  smartTagViews?: SmartTagView[];
  relations?: Record<string, string[]>;
  readingStatus?: Record<string, ReadingStatus>;
  remarks?: Record<string, string>;
};
export const blank: LibraryState = {
  added: [],
  removed: [],
  folders: defaultFolders,
  moved: {},
  stars: [],
  visits: {},
};
export function libraryPapers(state: LibraryState, catalog: Paper[]) {
  const seen = new Set(state.removed);
  const result: Paper[] = [];
  // An imported paper can also appear in the next catalogue refresh.
  // Preserve its local metadata, folder overrides and position.
  const refreshed = new Map(catalog.map((p) => [p.id, p.folder]));
  for (const p of [...state.added, ...catalog]) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const raw = refreshed.get(p.id) ?? p.folder,
      origin = state.moveOrigins?.[p.id];
    const folder =
      origin !== undefined && raw !== origin ? raw : (state.moved[p.id] ?? raw);
    const patch = state.metadata?.[p.id];
    result.push(
      !patch && folder === p.folder ? p : { ...p, ...patch, id: p.id, folder },
    );
  }
  return result;
}

export function recordVisit(
  state: LibraryState,
  id: string,
  page?: number,
): LibraryState {
  if (state.removed.includes(id)) return state;
  return {
    ...state,
    visits: {
      ...state.visits,
      [id]: {
        page: page ?? state.visits[id]?.page ?? 1,
        time: Date.now(),
        ...(page
          ? {
              high: Math.max(
                page,
                state.visits[id]?.high ?? state.visits[id]?.page ?? 1,
              ),
            }
          : state.visits[id]?.high
            ? { high: state.visits[id].high }
            : {}),
      },
    },
  };
}

export function removePaper(state: LibraryState, id: string): LibraryState {
  const visits = { ...state.visits },
    moved = { ...state.moved },
    moveOrigins = { ...state.moveOrigins };
  delete moveOrigins[id];
  delete visits[id];
  delete moved[id];
  let tags = state.tags;
  if (tags && id in tags) {
    tags = { ...tags };
    delete tags[id];
  }
  let readingStatus = state.readingStatus;
  if (readingStatus && id in readingStatus) {
    readingStatus = { ...readingStatus };
    delete readingStatus[id];
  }
  let remarks = state.remarks;
  if (remarks && id in remarks) {
    remarks = { ...remarks };
    delete remarks[id];
  }
  let relations = state.relations;
  if (relations) {
    const nextRel: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(relations)) {
      if (k === id) continue;
      const kept = list.filter((other) => other !== id);
      if (kept.length) nextRel[k] = kept;
    }
    relations = nextRel;
  }
  return {
    ...state,
    visits,
    moved,
    ...(state.moveOrigins ? { moveOrigins } : {}),
    ...(tags ? { tags } : {}),
    ...(readingStatus ? { readingStatus } : {}),
    ...(remarks ? { remarks } : {}),
    ...(relations ? { relations } : {}),
    removed: state.removed.includes(id)
      ? state.removed
      : [...state.removed, id],
    added: state.added.filter((p) => p.id !== id),
    stars: state.stars.filter((x) => x !== id),
  };
}

export type Source = {
  kind: "deepseek" | "custom";
  base: string;
  model: string;
  configured: boolean;
};
export const defaultSource: Source = {
  kind: "deepseek",
  base: "https://api.deepseek.com",
  model: "deepseek-flash",
  configured: false,
};
export const engineName = (s: Source) => s.model;
export const authorLabel = (p: Paper) =>
  p.authors.includes(",")
    ? p.authors.split(",")[0] + " 等"
    : p.authors || "作者未注明";
export { read as readLocal, write as saveLocal } from "./workspace.ts";
