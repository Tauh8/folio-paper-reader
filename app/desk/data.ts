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
export type LibraryState = {
  added: Paper[];
  removed: string[];
  folders: string[];
  moved: Record<string, string>;
  stars: string[];
  visits: Record<string, { page: number; time: number; high?: number }>;
  metadata?: Record<string, Partial<Paper>>;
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
  for (const p of [...state.added, ...catalog]) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const folder = state.moved[p.id] ?? p.folder;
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
    moved = { ...state.moved };
  delete visits[id];
  delete moved[id];
  return {
    ...state,
    visits,
    moved,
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
