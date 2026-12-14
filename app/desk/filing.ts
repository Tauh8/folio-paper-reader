import {
  libraryPapers,
  type Catalog,
  type LibraryState,
  type Paper,
} from "./data.ts";
import type { FolderRoadmap, RoadmapStore } from "./roadmap.ts";

export const slash = " / ";
export function parent(path: string) {
  return path.split(slash).slice(0, -1).join(slash);
}
export function leaf(path: string) {
  return path.split(slash).at(-1) || "";
}
export function join(dir: string, name: string) {
  return dir ? dir + slash + name : name;
}
export function within(path: string, dir: string) {
  return path === dir || path.startsWith(dir + slash);
}
export function foldersIn(paths: Iterable<string>) {
  const set = new Set<string>();
  for (const path of paths) {
    if (!path || set.has(path)) continue;
    let built = "";
    for (const name of path.split(slash)) {
      built = join(built, name);
      if (built) set.add(built);
    }
  }
  return [...set];
}
export function directories(
  state: LibraryState,
  source: string[],
  papers: Paper[],
) {
  const hidden = new Set(state.hiddenFolders);
  return foldersIn([
    ...source.filter((path) => !hidden.has(path)),
    ...state.folders,
    ...papers.map((p) => p.folder),
  ]);
}
// These are logical folder names, never filesystem paths.
export function validName(s: string) {
  return (
    !!s.trim() &&
    s.length <= 80 &&
    !/[\\/\p{Cc}\p{Cf}]/u.test(s) &&
    ![".", "..", "__proto__", "constructor", "prototype"].includes(s.trim())
  );
}
export function normalizedPath(value: string) {
  const parts = value.split("/").map((s) => s.trim());
  return parts.length <= 10 && parts.every(validName) && value.length <= 300
    ? parts.join(slash)
    : "";
}
export type Move = { id: string; from: string; to: string };
export type Filing = {
  moves: Move[];
  add: string[];
  drop: string[];
  rename?: [string, string];
};
export function relocate(papers: Paper[], to: string): Move[] {
  return papers
    .filter((p) => p.folder !== to)
    .map((p) => ({ id: p.id, from: p.folder, to }));
}
export function placement(
  moves: Move[],
  folders: string[],
  extra: string[] = [],
): Filing {
  const existing = new Set(folders);
  return {
    moves,
    add: foldersIn([...extra, ...moves.map((m) => m.to)]).filter(
      (p) => !existing.has(p),
    ),
    drop: [],
  };
}
export function restructure(
  from: string,
  to: string | null,
  folders: string[],
  papers: Paper[],
): Filing {
  if (!from || !folders.includes(from))
    throw Error("原文件夹已变更，请刷新后重试");
  if (to !== null) {
    if (!to || within(to, from)) throw Error("请选择原文件夹以外的位置");
    if (folders.includes(to)) throw Error("目标位置已有同名文件夹");
  }
  const drop = folders.filter((p) => within(p, from));
  const dest = (path: string) =>
    to === null ? parent(from) : to + path.slice(from.length);
  return {
    moves: papers
      .filter((p) => within(p.folder, from))
      .map((p) => ({ id: p.id, from: p.folder, to: dest(p.folder) })),
    drop,
    add: to === null ? [] : drop.map(dest),
    rename: to === null ? undefined : [from, to],
  };
}
export function reverse(change: Filing): Filing {
  const { moves, add, drop, rename } = change;
  return {
    moves: moves.map(({ id, from, to }) => ({ id, from: to, to: from })),
    add: drop,
    drop: add,
    rename: rename ? [rename[1], rename[0]] : undefined,
  };
}
export function applyFiling(
  state: LibraryState,
  catalog: Catalog,
  change: Filing,
): LibraryState {
  const all = libraryPapers({ ...state, removed: [] }, catalog.papers);
  const current = new Set(directories(state, catalog.folders, all));
  const { drop, add, moves } = change;
  const stale = () => Error("文献位置或文件夹已变化，请重新检查后操作。");
  if (drop.some((p) => !current.has(p)) || add.some((p) => current.has(p)))
    throw stale();
  const hidden = new Set(state.hiddenFolders),
    removed = new Set(drop);
  for (const p of drop) {
    current.delete(p);
    hidden.add(p);
  }
  for (const p of add) {
    current.add(p);
    hidden.delete(p);
  }
  const byId = new Map(all.map((p) => [p.id, p.folder]));
  const moved = { ...state.moved },
    moveOrigins = { ...state.moveOrigins };
  const originals = new Map(
    [...state.added, ...catalog.papers].map((p) => [p.id, p.folder]),
  );
  const seen = new Set<string>();
  for (const { id, from, to } of moves) {
    if (
      !id ||
      seen.has(id) ||
      byId.get(id) !== from ||
      (to && !current.has(to))
    )
      throw stale();
    seen.add(id);
    byId.set(id, to);
    moved[id] = to;
    moveOrigins[id] = originals.get(id)!;
  }
  // Never orphan new imports on undo, or silently fold a newly added subfolder into its parent.
  if (removed.size) {
    for (const path of byId.values()) if (removed.has(path)) throw stale();
    for (const path of current) if (removed.has(parent(path))) throw stale();
  }
  return {
    ...state,
    moved,
    moveOrigins,
    folders: [...current],
    hiddenFolders: [...hidden],
  };
}
export function rebind(map: FolderRoadmap, [from, to]: [string, string]) {
  if (!within(map.folder, from)) return map;
  const replace = (path: string) =>
    within(path, from) ? to + path.slice(from.length) : path;
  const b = map.reorganizationBackup;
  return {
    ...map,
    folder: replace(map.folder),
    reorganizationBackup: b && {
      moved: Object.fromEntries(
        Object.entries(b.moved).map(([id, p]) => [id, p ? replace(p) : p]),
      ),
      addedFolders: b.addedFolders.map(replace),
    },
  };
}
export function rebindAll(
  maps: RoadmapStore,
  rename: [string, string],
): RoadmapStore {
  return Object.fromEntries(
    Object.values(maps).map((m) => {
      const next = rebind(m, rename);
      return [next.folder, next];
    }),
  );
}
export type Advice = { index: number; folder: string; reason: string };
export function recommendations(
  papers: Paper[],
  items: Advice[],
  root: string,
  known: string[],
  create: boolean,
) {
  const targets = new Map<number, Advice>(),
    repeated = new Set<number>();
  const existing = new Set(known);
  for (const item of items) {
    if (
      !Number.isInteger(item.index) ||
      item.index < 1 ||
      item.index > papers.length ||
      typeof item.folder !== "string"
    )
      continue;
    if (targets.has(item.index)) repeated.add(item.index);
    targets.set(item.index, item);
  }
  return papers.map((paper, i) => {
    const item = targets.get(i + 1);
    const path =
      item && !repeated.has(i + 1) ? normalizedPath(item.folder) : "";
    const destination =
      path && (!root || within(path, root)) && (create || existing.has(path))
        ? path
        : paper.folder;
    return {
      paper,
      suggestion: destination === paper.folder ? "" : destination,
      destination,
      reason:
        destination === paper.folder
          ? "保留原位置"
          : typeof item?.reason === "string"
            ? item.reason.slice(0, 110)
            : "",
      checked: destination !== paper.folder,
    };
  });
}
