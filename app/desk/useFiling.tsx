import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { Undo2 } from "lucide-react";
import {
  type Catalog,
  type Paper,
  type Source,
  type LibraryState,
  libraryPapers,
} from "./data";
import {
  type Filing,
  applyFiling,
  directories,
  foldersIn,
  join,
  leaf,
  placement,
  rebind,
  rebindAll,
  relocate,
  restructure,
  reverse,
  within,
} from "./filing";
import {
  FileDialog,
  FolderMenu,
  useDrag,
  type Request,
  type Folders,
} from "./FileManager";
import type { FolderRoadmap, RoadmapStore } from "./roadmap";
import { desktopStore } from "./workspace";
import AutoFile from "./AutoFile";

type Update<T> = (change: (s: T) => T) => void;
export function useFiling({
  state,
  catalog,
  papers,
  path,
  selected,
  select,
  library,
  update,
  renamePaper,
  roadmaps,
  saveMaps,
  draft,
  setDraft,
  source,
  settings,
  notify,
  reading,
}: {
  state: LibraryState;
  catalog: Catalog;
  papers: Paper[];
  path: string;
  selected: string[];
  select: (ids: string[]) => void;
  library: (v: string) => void;
  update: Update<LibraryState>;
  renamePaper: (paper: Paper) => void;
  roadmaps: RoadmapStore;
  saveMaps: Update<RoadmapStore>;
  draft: FolderRoadmap | null;
  setDraft: (d: FolderRoadmap) => void;
  source: Source;
  settings: () => void;
  notify: (s: string) => void;
  reading: boolean;
}) {
  const [request, setRequest] = useState<Request | null>(null);
  const [at, setAt] = useState<{ x: number; y: number; path: string } | null>(
    null,
  );
  const [ai, setAI] = useState<{
    papers: Paper[];
    scope: string;
    root: string;
  } | null>(null);
  const [undo, setUndo] = useState<{ plan: Filing; returnTo?: string } | null>(
    null,
  );
  const last = useRef("");
  const closeMenu = useCallback(() => setAt(null), []);
  const folders = directories(state, catalog.folders, papers);
  const all = state.removed.length
    ? libraryPapers({ ...state, removed: [] }, catalog.papers)
    : papers;
  const counts = new Map<string, number>();
  const direct = new Map<string, number>();
  const selectedSet = new Set(selected);
  const picked = papers.filter((p) => selectedSet.has(p.id));
  for (const p of papers) direct.set(p.folder, (direct.get(p.folder) || 0) + 1);
  for (const [folder, n] of direct)
    for (const name of foldersIn([folder]))
      counts.set(name, (counts.get(name) || 0) + n);
  const matches = (dir: string) =>
    Object.values(roadmaps).some((r) => within(r.folder, dir)) ||
    !!(draft && within(draft.folder, dir));
  function open(p: string) {
    library(p ? "folder:" + p : "all");
  }
  function apply(plan: Filing, dest?: string, back = false) {
    setRequest(null);
    setAI(null);
    const rename = plan.rename;
    if (!rename && plan.drop.some(matches)) {
      notify("文件夹已绑定路线图，请先解除绑定。");
      return;
    }
    if (rename && matches(rename[1])) {
      notify("目标目录已有路线图，请换一个名称。");
      return;
    }
    update((previous) => {
      try {
        const next = applyFiling(previous, catalog, plan);
        if (rename) {
          if (Object.values(roadmaps).some((r) => within(r.folder, rename[0])))
            saveMaps((s) => rebindAll(s, rename));
          if (draft) setDraft(rebind(draft, rename));
        }
        setUndo(
          back
            ? null
            : {
                plan: reverse(plan),
                returnTo: dest !== undefined ? path : undefined,
              },
        );
        if (dest !== undefined) open(dest);
        else select([]);
        const metaCount = plan.metadata?.length ?? 0;
        notify(
          back
            ? "已撤销整理"
            : rename
              ? "文件夹已更新"
              : plan.drop.length
                ? "已删除文件夹，文献已保留"
                : plan.moves.length && metaCount
                  ? `已移动 ${plan.moves.length} 篇文献并补全 ${metaCount} 篇元信息`
                  : plan.moves.length
                    ? "已移动 " + plan.moves.length + " 篇文献"
                    : metaCount
                      ? `已补全 ${metaCount} 篇文献元信息`
                      : "已新建文件夹",
        );
        return next;
      } catch (e) {
        notify((e as Error).message);
        return previous;
      }
    });
  }
  function revert() {
    if (undo) apply(undo.plan, undo.returnTo, true);
  }
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      reading ||
      e.defaultPrevented ||
      document.querySelector("dialog[open]") ||
      (e.target instanceof Element &&
        e.target.closest(
          "input:not([type=checkbox]),textarea,select,[contenteditable=true]",
        ))
    )
      return;
    if (
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "z" &&
      !e.shiftKey &&
      undo
    ) {
      e.preventDefault();
      revert();
    }
    if (e.key === "Escape") {
      select([]);
      closeMenu();
    }
    if (e.key === "F2" && !e.repeat) {
      const id =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>("[data-paper-id]")?.dataset.paperId
          : undefined;
      const paper = id
        ? papers.find((p) => p.id === id)
        : picked.length === 1
          ? picked[0]
          : undefined;
      if (paper) {
        e.preventDefault();
        closeMenu();
        renamePaper(paper);
      } else if (path && !picked.length) {
        e.preventDefault();
        setRequest({ action: "rename", path });
      }
    }
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey(e);
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  function beginAI(items: Paper[], scope: string, root: string) {
    closeMenu();
    if (!items.length) return notify("这里还没有文献");
    setAI({ papers: items, scope, root });
  }
  const events = useDrag((payload, target) => {
    try {
      if ("folder" in payload) {
        const dest = join(target, leaf(payload.folder));
        apply(restructure(payload.folder, dest, folders, all), dest);
      } else apply(placement(relocate(payload.papers, target), folders));
    } catch (e) {
      notify((e as Error).message);
    }
  });
  const actions: Folders = {
    ...events,
    open,
    counts,
    menu(e, dir) {
      e.preventDefault();
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      setAt({ path: dir, x: e.clientX || r.left, y: e.clientY || r.bottom });
    },
  };
  function group(p: Paper) {
    return selectedSet.has(p.id) ? picked : [p];
  }
  return {
    folders,
    actions,
    uncategorized: direct.get("") || 0,
    beginAI,
    picked,
    create: (dir: string) => setRequest({ action: "create", path: dir }),
    move: (p?: Paper) => {
      const items = p ? group(p) : picked;
      if (items.length)
        setRequest({ action: "move", path: items[0].folder, papers: items });
    },
    drag: (p: Paper) => actions.drag({ papers: group(p) }),
    check: (p: Paper, range: boolean, checked: boolean, filtered: Paper[]) => {
      const first = filtered.findIndex((r) => r.id === last.current),
        end = filtered.indexOf(p);
      const items =
        range && first >= 0
          ? filtered.slice(Math.min(first, end), Math.max(first, end) + 1)
          : [p];
      last.current = p.id;
      for (const r of items)
        if (checked) selectedSet.add(r.id);
        else selectedSet.delete(r.id);
      select([...selectedSet]);
    },
    undo: undo && (
      <button
        className="desk-control undo-filing"
        title="撤销上次整理 (⌘/Ctrl Z)"
        onClick={revert}
      >
        <Undo2 />
        撤销整理
      </button>
    ),
    overlays: (
      <>
        {at && (
          <FolderMenu
            at={at}
            close={closeMenu}
            run={(action) => {
              setRequest({ action, path: at.path });
              closeMenu();
            }}
            ai={
              desktopStore()
                ? (dir) =>
                    beginAI(
                      papers.filter((p) => within(p.folder, dir)),
                      dir,
                      dir,
                    )
                : undefined
            }
          />
        )}
        {request && (
          <FileDialog
            request={request}
            folders={folders}
            all={all}
            protectedFolder={matches(request.path)}
            close={() => setRequest(null)}
            apply={apply}
          />
        )}
        {ai && (
          <AutoFile
            papers={ai.papers}
            scope={ai.scope}
            initial={ai.root}
            folders={folders}
            stateMetadata={state.metadata}
            source={source}
            close={() => setAI(null)}
            settings={() => {
              setAI(null);
              settings();
            }}
            apply={apply}
          />
        )}
      </>
    ),
  };
}
