"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  LibraryBig,
  Clock3,
  Star,
  Folder,
  Plus,
  Languages,
  MessagesSquare,
  Settings,
  ChevronRight,
  ChevronLeft,
  Search,
  Menu,
  BookOpen,
  Ellipsis,
  ArrowUpDown,
  X,
  SlidersHorizontal,
  Check,
  FolderInput,
  Trash2,
  ExternalLink,
  Compass,
  ArrowRight,
} from "lucide-react";
import {
  blank,
  samples,
  type Paper,
  type Catalog,
  type State,
  type Source,
  defaultSource,
  authorLabel,
  readLocal,
  saveLocal,
  fileSave,
  fileRemove,
  parsePdf,
  loadOutline,
  streamAI,
} from "./data";
import { Modal, ImportDialog } from "./Dialogs";
import SettingsModal, { type SettingsTab } from "./SettingsModal";
import Image from "next/image";
import Reader from "./Reader";
import FileActions from "./FileActions";
import { libraryUrl } from "./marks";
import { paperAbstract } from "./paperAbstract";
import FolderTree from "./FolderTree";
import RoadmapView, { RoadmapGeneratorDialog } from "./RoadmapView";
import {
  PRIORITY_LABELS,
  ROLE_LABELS,
  findRoadmapForFolder,
  findRoadmapForPaper,
  orderedNodes,
  orderedStages,
  readRoadmaps,
  saveRoadmaps,
  stageFolderPath,
  type FolderRoadmap,
  type RoadmapStore,
} from "./roadmap";
import {
  decodeIncomingFile,
  handleTitlebarDoubleClick,
  handleTitlebarMouseDown,
  subscribeDesktopEvents,
} from "../../lib/desktop-bridge";
type View = "all" | "recent" | "stars" | string;
const coverNames: Record<string, string> = {
  attention: "Transformer",
  bert: "BERT",
  resnet: "ResNet",
};
function PdfMark() {
  return (
    <span className="pdf-mark" aria-hidden="true">
      <span>PDF</span>
    </span>
  );
}

const noopSubscribe = () => () => {};
function setRoute(hash: string) {
  window.location.hash = hash;
}
function readRoute() {
  try {
    return decodeURIComponent(
      window.location.hash.match(/^#read\/(.+)$/)?.[1] || "",
    );
  } catch {
    return "";
  }
}
export default function Desk({
  catalog,
  onRefreshCatalog,
}: {
  catalog?: Catalog;
  onRefreshCatalog?: () => Promise<void>;
}) {
  const ready = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  return (
    <Workspace
      key={ready ? "client" : "preview"}
      catalog={catalog}
      onRefreshCatalog={onRefreshCatalog}
      ready={ready}
    />
  );
}
function Workspace({
  catalog,
  onRefreshCatalog,
  ready,
}: {
  catalog?: Catalog;
  onRefreshCatalog?: () => Promise<void>;
  ready: boolean;
}) {
  const defaultState = useMemo(
    () => (catalog ? { ...blank, folders: catalog.folders } : blank),
    [catalog],
  );
  const [state, showState] = useState<State>(() =>
      ready
        ? { ...defaultState, ...readLocal("library", defaultState) }
        : defaultState,
    ),
    [view, setView] = useState<View>("all"),
    [active, setActive] = useState(ready ? readRoute : ""),
    [initialTab, setInitialTab] = useState<"translate" | "ask">("translate"),
    [query, setQuery] = useState(""),
    [sort, setSort] = useState("default"),
    [viewMode, setViewMode] = useState<"table" | "grid" | "roadmap">("table"),
    [roadmaps, setRoadmaps] = useState<RoadmapStore>(() =>
      ready ? readRoadmaps() : {},
    ),
    [draftRoadmap, setDraftRoadmap] = useState<FolderRoadmap | null>(null),
    [focusPaperId, setFocusPaperId] = useState(""),
    [menu, setMenu] = useState(""),
    [dialog, setDialog] = useState(""),
    [settingsTab, setSettingsTab] = useState<SettingsTab>("model"),
    [field, setField] = useState(""),
    [target, setTarget] = useState<Paper | null>(null),
    [source, setSource] = useState<Source>(defaultSource),
    [mobileNav, setMobileNav] = useState(false),
    [toast, setToast] = useState(""),
    [folderError, setFolderError] = useState("");
  const [openIds, setOpenIds] = useState<string[]>(() =>
      ready
        ? [
            ...new Set([
              ...readLocal<string[]>("open-tabs", []),
              ...(active ? [active] : []),
            ]),
          ]
        : [],
    ),
    [selected, setSelected] = useState<string[]>([]),
    [sideFold, setSideFold] = useState(false),
    [listPage, setListPage] = useState(1),
    [perPage, setPerPage] = useState(20),
    [busyTitle, setBusyTitle] = useState<string[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({
    attention: "注意力机制就是你所需要的全部",
    bert: "BERT：面向语言理解的深度双向 Transformer 预训练",
    resnet: "用于图像识别的深度残差学习",
    vit: "一张图像等于 16×16 个词：大规模图像识别中的 Transformer",
    layernorm: "层归一化",
    adam: "Adam：一种随机优化方法",
    ...(ready ? readLocal("translated-titles", {}) : {}),
  });
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const folders = catalog
    ? Array.from(new Set([...catalog.folders, ...state.folders]))
    : state.folders;
  const papers = [...state.added, ...(catalog?.papers ?? samples)]
    .filter((p) => !state.removed.includes(p.id))
    .map((p) => ({ ...p, folder: state.moved[p.id] ?? p.folder }));
  const paper = papers.find((p) => p.id === active);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 3200);
  }, []);
  useEffect(() => {
    if (!ready) return;
    fetch("/api/reader/source")
      .then((r) => r.json() as Promise<Source>)
      .then((v) => {
        if (v.kind) setSource(v);
      })
      .catch(() => {});
    function hash() {
      const id = readRoute();
      setActive(id);
      if (id) setOpenIds((old) => (old.includes(id) ? old : [...old, id]));
    }
    window.addEventListener("hashchange", hash);
    return () => window.removeEventListener("hashchange", hash);
  }, [ready]);
  const memoryState = useRef(state);
  const unsaved = useRef(false);
  useEffect(() => {
    if (!ready) return;
    function sync() {
      if (unsaved.current) return;
      const latest = { ...defaultState, ...readLocal("library", defaultState) };
      memoryState.current = latest;
      showState(latest);
    }
    const change = (event: StorageEvent) => {
      if (event.key === "whale.library" || event.key === null) sync();
      if (event.key === "whale.roadmaps" || event.key === null) {
        setRoadmaps(readRoadmaps());
      }
    };
    window.addEventListener("storage", change);
    sync();
    return () => window.removeEventListener("storage", change);
  }, [ready, defaultState]);
  function setState(change: (previous: State) => State) {
    function commit() {
      const previous = unsaved.current
        ? memoryState.current
        : { ...defaultState, ...readLocal("library", defaultState) };
      const next = change(previous);
      memoryState.current = next;
      try {
        saveLocal("library", next);
        unsaved.current = false;
      } catch {
        unsaved.current = true;
        notify("浏览器存储已满，文献状态暂存于当前窗口。");
      }
      showState(next);
    }
    if (navigator.locks) void navigator.locks.request("whale.library", commit);
    else commit();
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (location.hash) setRoute("");
        setTimeout(() => search.current?.focus(), 50);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSettingsTab("model");
        setDialog("settings");
      }
      if (e.key === "Escape") {
        setMenu("");
        setMobileNav(false);
      }
    }
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!menu) return;
    function dismiss(e: PointerEvent) {
      if (!(e.target as Element).closest(".menu-host")) setMenu("");
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);
  useEffect(() => {
    if (ready)
      try {
        saveLocal("open-tabs", openIds);
      } catch {}
  }, [ready, openIds]);
  function resetList() {
    setListPage(1);
    setSelected([]);
  }
  function open(p: Paper, tab: "translate" | "ask" = "translate") {
    setInitialTab(tab);
    setMenu("");
    setMobileNav(false);
    setActive(p.id);
    setRoute("read/" + encodeURIComponent(p.id));
    setState((s) => ({
      ...s,
      visits: {
        ...s.visits,
        [p.id]: { page: s.visits[p.id]?.page || 1, time: Date.now() },
      },
    }));
  }
  function persistRoadmaps(change: (old: RoadmapStore) => RoadmapStore) {
    setRoadmaps((old) => {
      const next = change(old);
      try {
        saveRoadmaps(next);
      } catch {
        notify("浏览器存储已满，路线图暂存于当前窗口。");
      }
      return next;
    });
  }
  function library(v: View) {
    resetList();
    setView(v);
    setQuery("");
    setActive("");
    if (location.hash) setRoute("");
    setMenu("");
    setMobileNav(false);
    setFocusPaperId("");
    if (viewMode === "roadmap") {
      setViewMode("table");
    }
  }
  function openRoadmapNode(folder: string, pid: string) {
    resetList();
    setView("folder:" + folder);
    setQuery("");
    setActive("");
    if (location.hash) setRoute("");
    setMenu("");
    setMobileNav(false);
    setViewMode("roadmap");
    setFocusPaperId(pid);
  }
  function star(p: Paper) {
    setState((s) => ({
      ...s,
      stars: s.stars.includes(p.id)
        ? s.stars.filter((x) => x !== p.id)
        : [...s.stars, p.id],
    }));
  }
  let filtered = papers.filter(
    (p) =>
      (view === "all" ||
        (view === "recent" && state.visits[p.id]) ||
        (view === "stars" && state.stars.includes(p.id)) ||
        view === "folder:" + p.folder ||
        (view.startsWith("folder:") &&
          p.folder.startsWith(view.slice(7) + " / "))) &&
      [
        p.title,
        titles[p.id] || p.translatedTitle || "",
        p.authors,
        p.venue,
        p.folder,
        p.year,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );
  if (sort === "year") filtered = filtered.sort((a, b) => b.year - a.year);
  else if (sort === "title")
    filtered = filtered.sort((a, b) => a.title.localeCompare(b.title));
  else if (view === "recent" || sort === "recent")
    filtered = filtered.sort(
      (a, b) =>
        (state.visits[b.id]?.time || 0) - (state.visits[a.id]?.time || 0),
    );
  const recent = papers
    .filter((p) => state.visits[p.id])
    .sort((a, b) => state.visits[b.id].time - state.visits[a.id].time);
  const currentPage = Math.max(
    1,
    Math.min(listPage, Math.ceil(filtered.length / perPage)),
  );
  const pageRows = filtered.slice(
    (currentPage - 1) * perPage,
    currentPage * perPage,
  );
  const viewName =
    view === "all"
      ? "我的文献"
      : view === "recent"
        ? "最近阅读"
        : view === "stars"
          ? "星标文献"
          : view.replace("folder:", "");
  const folderView = view.startsWith("folder:");
  const activeFolderPath = folderView ? view.slice(7) : "";
  const roadmapFolderSet = useMemo(
    () =>
      new Set(
        Object.values(roadmaps)
          .filter((r) => r.status === "approved")
          .map((r) => r.folder),
      ),
    [roadmaps],
  );
  const boundRoadmap = useMemo(
    () =>
      activeFolderPath
        ? findRoadmapForFolder(roadmaps, activeFolderPath)
        : undefined,
    [roadmaps, activeFolderPath],
  );
  const activeRoadmap =
    draftRoadmap &&
    activeFolderPath &&
    (draftRoadmap.folder === activeFolderPath ||
      activeFolderPath.startsWith(draftRoadmap.folder + " / "))
      ? draftRoadmap
      : boundRoadmap;
  const roadmapRootFolder = activeRoadmap
    ? activeRoadmap.folder
    : activeFolderPath;
  const roadmapFolderPapers = roadmapRootFolder
    ? papers.filter(
        (p) =>
          p.folder === roadmapRootFolder ||
          p.folder.startsWith(roadmapRootFolder + " / "),
      )
    : [];
  const effectiveViewMode: "table" | "grid" | "roadmap" =
    viewMode === "roadmap" && activeRoadmap
      ? "roadmap"
      : viewMode === "grid"
        ? "grid"
        : "table";
  const paperRoadmapMap = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<ReturnType<typeof findRoadmapForPaper>>
    >();
    for (const rm of Object.values(roadmaps)) {
      if (rm.status !== "approved") continue;
      const ordered = orderedNodes(rm);
      const stageMap = new Map(rm.stages.map((s) => [s.id, s]));
      const clusterMap = new Map((rm.clusters ?? []).map((c) => [c.id, c]));
      ordered.forEach((node, index) => {
        if (map.has(node.paperId)) return;
        const stage = stageMap.get(node.stageId) ?? rm.stages[0];
        if (!stage) return;
        const cluster = node.clusterId
          ? clusterMap.get(node.clusterId)
          : undefined;
        map.set(node.paperId, {
          roadmap: rm,
          node,
          stage,
          cluster,
          index,
          previous: index > 0 ? ordered[index - 1] : undefined,
          next: index < ordered.length - 1 ? ordered[index + 1] : undefined,
        });
      });
    }
    return map;
  }, [roadmaps]);
  function approveRoadmap(next: FolderRoadmap) {
    // Non-destructive binding: NEVER mutate existing user folders or paper locations
    persistRoadmaps((old) => {
      const now = Date.now();
      return {
        ...old,
        [next.folder]: {
          ...next,
          status: "approved",
          applyFolders: false,
          approvedAt: now,
          updatedAt: now,
          reorganizationBackup:
            next.reorganizationBackup ?? old[next.folder]?.reorganizationBackup,
        },
      };
    });
    setDraftRoadmap(null);
    setView("folder:" + next.folder);
    setViewMode("roadmap");
    notify("研究路线图已认可并绑定（保留原有文件夹结构不变）");
  }
  function restoreRoadmapFolders(rm: FolderRoadmap) {
    const backup = rm.reorganizationBackup;
    if (!backup) return;
    setState((s) => {
      const moved = { ...s.moved };
      for (const [pid, prev] of Object.entries(backup.moved)) {
        if (prev === null) delete moved[pid];
        else moved[pid] = prev;
      }
      const restoredPapers = [...s.added, ...(catalog?.papers ?? samples)]
        .filter((p) => !s.removed.includes(p.id))
        .map((p) => ({ ...p, folder: moved[p.id] ?? p.folder }));
      const occupied = new Set(restoredPapers.map((p) => p.folder));
      const addedSet = new Set(backup.addedFolders);
      const nextFolders = s.folders.filter(
        (f) => !addedSet.has(f) || occupied.has(f),
      );
      return { ...s, folders: nextFolders, moved };
    });
    persistRoadmaps((old) => ({
      ...old,
      [rm.folder]: {
        ...rm,
        applyFolders: false,
        reorganizationBackup: undefined,
        updatedAt: Date.now(),
      },
    }));
    if (activeFolderPath !== rm.folder) {
      setView("folder:" + rm.folder);
    }
    notify("已还原该文件夹的原始目录结构");
  }
  function deleteRoadmap(rm: FolderRoadmap) {
    if (draftRoadmap?.folder === rm.folder) setDraftRoadmap(null);
    persistRoadmaps((old) => {
      const next = { ...old };
      delete next[rm.folder];
      return next;
    });
    setViewMode("table");
    notify("已解除该文件夹的研究路线图绑定");
  }
  function openTool(tab: "translate" | "ask") {
    const p = recent[0] || papers.find((x) => x.id === "bert") || papers[0];
    if (p) open(p, tab);
    else begin("import");
  }
  async function translateTitle(p: Paper) {
    setBusyTitle((v) => [...v, p.id]);
    try {
      const abstract = await paperAbstract(p);
      const t = await streamAI(
        "translate",
        { mode: "title", text: p.title, abstract, language: "简体中文" },
        new AbortController().signal,
        () => {},
      );
      setTitles((old) => {
        const next = { ...old, [p.id]: t };
        try {
          saveLocal("translated-titles", next);
        } catch {}
        return next;
      });
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusyTitle((v) => v.filter((id) => id !== p.id));
    }
  }
  function begin(name: string, p: Paper | null = null) {
    setTarget(p);
    setField(name === "move" ? p?.folder || "" : "");
    setDialog(name);
    setFolderError("");
    setMenu("");
    setMobileNav(false);
  }
  async function addFiles(files: File[], folder: string, openFirst = false) {
    const items: Paper[] = [],
      failed: { file: File; reason: string }[] = [];
    for (const f of files) {
      let d;
      try {
        if (f.size > 256 * 1024 ** 2) throw Error("文件超过 256 MB");
        d = await parsePdf(f);
        const metadata = await d.getMetadata().catch(() => null);
        const info = metadata?.info as
          { Title?: string; Author?: string } | undefined;
        const id = crypto.randomUUID(),
          outline = await loadOutline(d).catch(() => []);
        const p = {
          id,
          title: info?.Title?.trim() || f.name.replace(/\.pdf$/i, ""),
          authors: info?.Author?.trim() || "",
          pages: d.numPages,
          year: 0,
          venue: "",
          sourceUrl: "",
          pdfUrl: "",
          folder,
          outline,
        };

        const copied = await fetch(libraryUrl(id) + "/import", {
          method: "POST",
          headers: {
            "X-Reader-Action": "1",
            "Content-Type": "application/pdf",
          },
          body: f,
        });
        if (!copied.ok) {
          if (catalog || ![404, 503].includes(copied.status))
            throw Error("未能保存到网站文献库，请稍后重试");
          await fileSave(id, f);
        }
        items.push(p);
      } catch (e) {
        const reason = e instanceof Error ? e : new Error();
        failed.push({
          file: f,
          reason:
            reason.name === "PasswordException"
              ? "文件已加密，请先解锁"
              : reason.name === "InvalidPDFException"
                ? "文件损坏或格式无效"
                : reason.message || "导入失败",
        });
      } finally {
        await d?.destroy().catch(() => {});
      }
    }
    if (items.length) {
      setState((s) => ({ ...s, added: [...items, ...s.added] }));
      setQuery("");
      resetList();
      setView(folder ? "folder:" + folder : "all");
      if (openFirst) open(items[0]);
      notify("已导入 " + items.length + " 篇文献");
    }
    return failed;
  }
  const desktopHandlers = useRef({
    openSettings: () => begin("source"),
    openImport: () => begin("import"),
    focusSearch: () => {
      if (location.hash) setRoute("");
      setTimeout(() => search.current?.focus(), 50);
    },
    goHome: () => library("all"),
    toggleSidebar: () => setSideFold((v) => !v),
    importIncoming: async (files: File[], openFirst: boolean) => {
      const targetFolder = folderView ? view.slice(7) : "";
      const failed = await addFiles(files, targetFolder, openFirst);
      if (failed.length) {
        notify(failed.map((f) => f.file.name + " · " + f.reason).join("；"));
      }
    },
  });
  useEffect(() => {
    desktopHandlers.current = {
      openSettings: () => begin("source"),
      openImport: () => begin("import"),
      focusSearch: () => {
        if (location.hash) setRoute("");
        setTimeout(() => search.current?.focus(), 50);
      },
      goHome: () => library("all"),
      toggleSidebar: () => setSideFold((v) => !v),
      importIncoming: async (files: File[], openFirst: boolean) => {
        const targetFolder = folderView ? view.slice(7) : "";
        const failed = await addFiles(files, targetFolder, openFirst);
        if (failed.length) {
          notify(failed.map((f) => f.file.name + " · " + f.reason).join("；"));
        }
      },
    };
  });
  useEffect(() => {
    if (!ready) return;
    return subscribeDesktopEvents((envelope) => {
      if (envelope.event === "command") {
        switch (envelope.payload?.name) {
          case "open-settings":
            desktopHandlers.current.openSettings();
            break;
          case "open-import":
            desktopHandlers.current.openImport();
            break;
          case "focus-search":
            desktopHandlers.current.focusSearch();
            break;
          case "go-home":
            desktopHandlers.current.goHome();
            break;
          case "toggle-sidebar":
            desktopHandlers.current.toggleSidebar();
            break;
          case "reload":
            window.location.reload();
            break;
        }
      } else if (envelope.event === "import-files") {
        const incoming = (envelope.payload?.files ?? [])
          .map(decodeIncomingFile)
          .filter((f): f is File => f !== null);
        if (incoming.length) {
          void desktopHandlers.current.importIncoming(
            incoming,
            envelope.payload?.openFirst !== false,
          );
        }
      }
    });
  }, [ready]);
  function rowMenu(p: Paper) {
    return (
      <div className="menu-host row-menu">
        <button
          className="icon-btn"
          aria-label={"更多操作：" + p.title}
          onClick={() => setMenu(menu === p.id ? "" : p.id)}
        >
          <Ellipsis />
        </button>
        {menu === p.id && (
          <div className="popup">
            <button onClick={() => open(p)}>
              <BookOpen />
              {p.availability === "reference" ? "查看书目信息" : "打开阅读"}
            </button>
            {(titles[p.id] || p.translatedTitle) && (
              <button
                disabled={busyTitle.includes(p.id)}
                onClick={() => {
                  setMenu("");
                  void translateTitle(p);
                }}
              >
                <Languages />
                {busyTitle.includes(p.id) ? "翻译中…" : "重新翻译标题"}
              </button>
            )}
            {p.availability !== "reference" && (
              <FileActions
                pid={p.id}
                showFolder={() =>
                  library(p.folder ? "folder:" + p.folder : "all")
                }
                close={() => setMenu("")}
                notify={notify}
              />
            )}
            <button onClick={() => begin("move", p)}>
              <FolderInput />
              移动到文件夹
            </button>
            {p.sourceUrl && (
              <a
                href={p.sourceUrl}
                target="_blank"
                rel="noreferrer"
                onClick={() => setMenu("")}
              >
                <ExternalLink />
                论文来源
              </a>
            )}
            <button className="danger" onClick={() => begin("remove", p)}>
              <Trash2 />
              移出文献库
            </button>
          </div>
        )}
      </div>
    );
  }
  function starBtn(p: Paper) {
    return (
      <button
        className={"icon-btn star " + (state.stars.includes(p.id) ? "on" : "")}
        aria-label={
          (state.stars.includes(p.id) ? "取消星标：" : "添加星标：") + p.title
        }
        aria-pressed={state.stars.includes(p.id)}
        onClick={() => star(p)}
      >
        <Star />
      </button>
    );
  }
  function card(p: Paper, i: number) {
    const art = coverNames[p.id]
      ? p.id
      : ["attention", "bert", "resnet"][i % 3];
    const rmInfo = paperRoadmapMap.get(p.id);
    return (
      <button key={p.id} className="shelf-card" onClick={() => open(p)}>
        <div
          className={"cover cover-" + art}
          style={{ backgroundImage: "url(/art/" + art + ".webp)" }}
        >
          <span className="cover-tag">
            {p.venue || "PDF"}
            {p.year ? " " + p.year : ""}
          </span>
          <span className="cover-title">
            {coverNames[p.id] || p.title.split(/[ :]/).slice(0, 2).join(" ")}
          </span>
          <span className="cover-corner" aria-hidden="true">
            ⌖
          </span>
        </div>
        <div className="card-info">
          {rmInfo && (
            <span
              className={"card-roadmap-badge accent-" + rmInfo.stage.accent}
              title={`路线图：${rmInfo.roadmap.title}`}
            >
              <Compass size={11} />#{String(rmInfo.index + 1).padStart(2, "0")}{" "}
              · {rmInfo.stage.title}
            </span>
          )}
          <h3>{p.title}</h3>
          <p>
            {authorLabel(p)}
            <span className="dot-sep">·</span>
            {p.availability === "reference"
              ? "论文书目"
              : state.visits[p.id]
                ? "读至第 " + state.visits[p.id].page + " 页"
                : p.pages + " 页"}
          </p>
        </div>
      </button>
    );
  }
  function navItem(
    v: View,
    text: string,
    icon: React.ReactNode,
    count?: number,
  ) {
    return (
      <button
        className={"nav-item " + (!paper && view === v ? "active" : "")}
        onClick={() => library(v)}
      >
        {icon}
        <span>{text}</span>
        {count !== undefined && <small>{count}</small>}
      </button>
    );
  }
  return (
    <div
      data-ready={ready}
      className={"app-shell native " + (paper ? "reading" : "")}
    >
      <header
        className="app-header"
        onMouseDown={handleTitlebarMouseDown}
        onDoubleClick={handleTitlebarDoubleClick}
      >
        <button
          className="mobile-menu icon-btn"
          aria-label="打开导航"
          onClick={() => (paper ? library("all") : setMobileNav(true))}
        >
          <Menu />
        </button>
        <button
          className="wordmark"
          aria-label="Folio 首页"
          onClick={() => library("all")}
        >
          <Image
            src="/folio-logo.svg"
            alt=""
            width={102}
            height={32}
            unoptimized
          />
        </button>
        <div className="head-right">
          <button
            type="button"
            className="head-settings-btn"
            aria-label="系统设置"
            title="系统设置 (⌘,)"
            onClick={() => {
              setSettingsTab("model");
              setDialog("settings");
            }}
          >
            <Settings size={17} />
          </button>
        </div>
      </header>
      <nav className="document-tabs" aria-label="已打开的文献">
        <button
          className={"home-tab " + (!paper ? "current" : "")}
          onClick={() => library(view)}
        >
          首页
        </button>
        {openIds.map((id) => {
          const p = papers.find((a) => a.id === id);
          return p ? (
            <div
              className={"doc-tab " + (active === id ? "current" : "")}
              key={id}
            >
              <button title={p.title} onClick={() => open(p)}>
                {p.title}
              </button>
              <button
                className="tab-close"
                aria-label={"关闭标签：" + p.title}
                onClick={() => {
                  const rest = openIds.filter((x) => x !== id);
                  setOpenIds(rest);
                  if (active === id) {
                    const last = papers.find(
                      (x) => x.id === rest[rest.length - 1],
                    );
                    if (last) open(last);
                    else library(view);
                  }
                }}
              >
                <X />
              </button>
            </div>
          ) : null;
        })}
      </nav>
      <div className="native-body">
        {!paper && (
          <>
            <div
              className={"mobile-shade " + (mobileNav ? "show" : "")}
              onClick={() => setMobileNav(false)}
            />
            <aside
              className={
                "sidebar native-sidebar " +
                (mobileNav ? "show" : "") +
                (sideFold ? " folded" : "")
              }
            >
              <button
                className="side-toggle"
                aria-label={sideFold ? "展开导航" : "收起导航"}
                onClick={() => setSideFold(!sideFold)}
              >
                <ChevronRight />
              </button>
              <div className="side-body">
                <h2>文献阅读</h2>
                {navItem("recent", "最近阅读", <Clock3 />)}
                {navItem("all", "我的文献", <LibraryBig />)}
                {navItem("stars", "星标文献", <Star />)}
                <div className="nav-section">
                  <div className="side-label">
                    我的文件夹
                    <button
                      className="tiny-btn"
                      aria-label="新建文件夹"
                      onClick={() => begin("folder")}
                    >
                      <Plus />
                    </button>
                  </div>
                  <FolderTree
                    ready={ready}
                    folders={folders}
                    active={view}
                    roadmapFolders={roadmapFolderSet}
                    onOpen={(folder) => library("folder:" + folder)}
                  />
                </div>
                <div className="nav-section tools">
                  <div className="side-label">阅读工具</div>
                  <button
                    className="nav-item"
                    onClick={() => openTool("translate")}
                  >
                    <Languages />
                    划词翻译
                  </button>
                  <button className="nav-item" onClick={() => openTool("ask")}>
                    <MessagesSquare />
                    智能问答
                  </button>
                </div>
              </div>
              <div className="side-settings-foot">
                <button
                  type="button"
                  className="nav-item"
                  onClick={() => {
                    setSettingsTab("model");
                    setDialog("settings");
                  }}
                >
                  <Settings />
                  系统设置
                </button>
              </div>
            </aside>
          </>
        )}
        <main className="workspace">
          {paper ? (
            <Reader
              key={paper.id}
              paper={paper}
              showFolder={() =>
                library(paper.folder ? "folder:" + paper.folder : "all")
              }
              savedPage={state.visits[paper.id]?.page || 1}
              initialTab={initialTab}
              source={source}
              settings={() => {
                setSettingsTab("model");
                setDialog("settings");
              }}
              starred={state.stars.includes(paper.id)}
              toggleStar={() => star(paper)}
              savePage={(n) =>
                setState((s) => ({
                  ...s,
                  visits: {
                    ...s.visits,
                    [paper.id]: { page: n, time: Date.now() },
                  },
                }))
              }
              notify={notify}
              roadmapContext={paperRoadmapMap.get(paper.id) ?? null}
              onOpenRoadmap={openRoadmapNode}
              onOpenPaperById={(pid) => {
                const targetPaper = papers.find((x) => x.id === pid);
                if (targetPaper) open(targetPaper);
              }}
            />
          ) : (
            <div
              className={
                "library-scroll " +
                (effectiveViewMode === "roadmap" && activeRoadmap
                  ? "roadmap-mode"
                  : "")
              }
            >
              <div
                className={
                  "library-content " +
                  (effectiveViewMode === "roadmap" && activeRoadmap
                    ? "roadmap-mode"
                    : "")
                }
              >
                {!(effectiveViewMode === "roadmap" && activeRoadmap) && (
                  <>
                    <div className="library-tools">
                      <div className="library-buttons">
                        <button
                          className="primary import"
                          onClick={() => begin("import")}
                        >
                          <Plus />
                          导入
                        </button>
                        <button
                          className="desk-control"
                          onClick={() => begin("folder")}
                        >
                          <Folder />
                          新建
                        </button>
                        <button
                          className="desk-control ai-shortcut"
                          onClick={() => openTool("ask")}
                        >
                          <MessagesSquare />
                          智能问答
                        </button>
                        {folderView && (
                          <button
                            className={
                              "desk-control roadmap-shortcut " +
                              (effectiveViewMode === "roadmap" ? "active" : "")
                            }
                            onClick={() => {
                              if (activeRoadmap) {
                                setViewMode(
                                  effectiveViewMode === "roadmap"
                                    ? "table"
                                    : "roadmap",
                                );
                              } else if (roadmapFolderPapers.length === 0) {
                                notify("当前文件夹还没有文献，请先导入论文");
                              } else {
                                begin("roadmap-gen");
                              }
                            }}
                          >
                            <Compass />
                            {activeRoadmap
                              ? effectiveViewMode === "roadmap"
                                ? "返回列表"
                                : "研究路线图"
                              : "整理路线图"}
                          </button>
                        )}
                      </div>
                      <div className="library-filters">
                        <label className="search">
                          <Search />
                          <input
                            ref={search}
                            value={query}
                            onChange={(e) => {
                              resetList();
                              setQuery(e.target.value);
                            }}
                            placeholder="搜索"
                            aria-label="搜索文献"
                          />
                          {query && (
                            <button
                              className="tiny-btn"
                              aria-label="清除搜索"
                              onClick={() => {
                                resetList();
                                setQuery("");
                              }}
                            >
                              <X />
                            </button>
                          )}
                        </label>
                        <select
                          aria-label="按文件夹筛选"
                          className="desk-control folder-filter"
                          value={folderView ? view : ""}
                          onChange={(e) => library(e.target.value || "all")}
                        >
                          <option value="">文件夹</option>
                          {folders.map((f) => (
                            <option key={f} value={"folder:" + f}>
                              {f}
                            </option>
                          ))}
                        </select>
                        <div className="menu-host">
                          <button
                            className="desk-control"
                            onClick={() =>
                              setMenu(menu === "sort" ? "" : "sort")
                            }
                          >
                            <SlidersHorizontal />
                            筛选排序
                          </button>
                          {menu === "sort" && (
                            <div className="popup">
                              {Object.entries({
                                default: "默认排序",
                                year: "发表年份",
                                title: "文献标题",
                                recent: "最近阅读",
                              }).map(([v, t]) => (
                                <button
                                  key={v}
                                  onClick={() => {
                                    resetList();
                                    setSort(v);
                                    setMenu("");
                                  }}
                                >
                                  {t}
                                  {sort === v && <Check />}
                                </button>
                              ))}
                              <button onClick={() => library("stars")}>
                                <Star />
                                仅星标文献
                              </button>
                            </div>
                          )}
                        </div>
                        <select
                          className="desk-control"
                          aria-label="文献视图"
                          value={effectiveViewMode}
                          onChange={(e) =>
                            setViewMode(
                              e.target.value as "table" | "grid" | "roadmap",
                            )
                          }
                        >
                          <option value="table">表格视图</option>
                          <option value="grid">书架视图</option>
                          {activeRoadmap && (
                            <option value="roadmap">路线图</option>
                          )}
                        </select>
                      </div>
                    </div>
                    <div className="library-path">
                      <span>我的文献</span>
                      {(view !== "all" || query) && (
                        <>
                          <span>/</span>
                          <b>{query ? "搜索结果" : viewName}</b>
                        </>
                      )}
                      {selected.length > 0 && (
                        <button
                          className="select-action"
                          onClick={() => begin("move")}
                        >
                          移动选中 {selected.length} 篇
                        </button>
                      )}
                    </div>
                  </>
                )}
                {folderView &&
                  activeRoadmap &&
                  effectiveViewMode !== "roadmap" &&
                  !query &&
                  (() => {
                    const rmStages = orderedStages(activeRoadmap);
                    const mappedIds = new Set(
                      activeRoadmap.nodes.map((n) => n.paperId),
                    );
                    const totalMapped = roadmapFolderPapers.filter((p) =>
                      mappedIds.has(p.id),
                    ).length;
                    const readMapped = roadmapFolderPapers.filter(
                      (p) => mappedIds.has(p.id) && state.visits[p.id],
                    ).length;
                    const unmapped = roadmapFolderPapers.length - totalMapped;
                    return (
                      <div className="folder-roadmap-banner">
                        <div className="folder-roadmap-banner-top">
                          <div className="folder-roadmap-banner-info">
                            <span
                              className={
                                "folder-roadmap-status " +
                                (activeRoadmap.status === "draft"
                                  ? "draft"
                                  : "approved")
                              }
                            >
                              <Compass size={13} />
                              {activeRoadmap.status === "draft"
                                ? "路线图草稿 · 待认可"
                                : "已绑定研究路线图"}
                            </span>
                            <h3>{activeRoadmap.title}</h3>
                            <span className="folder-roadmap-progress">
                              已读 {readMapped}/{totalMapped} 篇
                              {unmapped > 0 ? ` · ${unmapped} 篇待纳入` : ""}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="folder-roadmap-open-btn"
                            onClick={() => setViewMode("roadmap")}
                          >
                            {activeRoadmap.status === "draft"
                              ? "审阅并认可"
                              : "打开路线图"}
                            <ArrowRight size={14} />
                          </button>
                        </div>
                        <div className="folder-roadmap-stages">
                          <button
                            type="button"
                            className={
                              "folder-stage-pill " +
                              (activeFolderPath === activeRoadmap.folder
                                ? "current"
                                : "")
                            }
                            onClick={() =>
                              library("folder:" + activeRoadmap.folder)
                            }
                          >
                            全部阶段
                          </button>
                          {rmStages.map((s) => {
                            const sf = stageFolderPath(activeRoadmap.folder, s);
                            const count = activeRoadmap.nodes.filter(
                              (n) => n.stageId === s.id,
                            ).length;
                            const exists = folders.includes(sf);
                            return (
                              <button
                                key={s.id}
                                type="button"
                                className={
                                  "folder-stage-pill accent-" +
                                  s.accent +
                                  (activeFolderPath === sf ? " current" : "")
                                }
                                onClick={() => {
                                  if (exists) library("folder:" + sf);
                                  else setViewMode("roadmap");
                                }}
                                title={
                                  exists
                                    ? `查看子文件夹：${sf}`
                                    : `在路线图中查看阶段：${s.title}`
                                }
                              >
                                <i aria-hidden="true" />
                                {String(s.order).padStart(2, "0")} {s.title}
                                <small>{count}</small>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                {effectiveViewMode === "roadmap" && activeRoadmap ? (
                  <RoadmapView
                    key={
                      activeRoadmap.id +
                      ":" +
                      activeRoadmap.status +
                      ":" +
                      focusPaperId
                    }
                    roadmap={activeRoadmap}
                    papers={roadmapFolderPapers}
                    existingFolders={folders}
                    titles={titles}
                    visits={state.visits}
                    stars={state.stars}
                    focusPaperId={focusPaperId}
                    initialFolderPath={activeFolderPath}
                    onClearFocus={() => setFocusPaperId("")}
                    onOpenPaper={(p) => open(p)}
                    onOpenFolder={(f) => {
                      if (!folders.includes(f)) {
                        notify(
                          "该子文件夹尚未创建，请先点击「认可并应用路线图」完成目录重排",
                        );
                        return;
                      }
                      setViewMode("table");
                      library("folder:" + f);
                    }}
                    onChangeDraft={(next) => {
                      if (next.status === "draft") {
                        setDraftRoadmap(next);
                      } else {
                        persistRoadmaps((old) => ({
                          ...old,
                          [next.folder]: next,
                        }));
                      }
                    }}
                    onApprove={approveRoadmap}
                    onDiscardDraft={() => {
                      setDraftRoadmap(null);
                      if (!boundRoadmap) setViewMode("table");
                      notify("已放弃路线图草稿");
                    }}
                    onRestoreFolders={() =>
                      restoreRoadmapFolders(activeRoadmap)
                    }
                    onDeleteRoadmap={() => deleteRoadmap(activeRoadmap)}
                    onOpenGenerator={() => begin("roadmap-gen")}
                    onBackToTable={() => setViewMode("table")}
                    notify={notify}
                  />
                ) : filtered.length ? (
                  effectiveViewMode === "grid" ? (
                    <div className="shelf-grid grid-results">
                      {pageRows.map(card)}
                    </div>
                  ) : (
                    <div className="table-scroller">
                      <div className="native-table">
                        <div className="native-row native-thead">
                          <input
                            type="checkbox"
                            aria-label="选中本页文献"
                            checked={
                              pageRows.length > 0 &&
                              pageRows.every((p) => selected.includes(p.id))
                            }
                            onChange={(e) =>
                              setSelected(
                                e.target.checked
                                  ? Array.from(
                                      new Set([
                                        ...selected,
                                        ...pageRows.map((p) => p.id),
                                      ]),
                                    )
                                  : selected.filter(
                                      (id) =>
                                        !pageRows.some((p) => p.id === id),
                                    ),
                              )
                            }
                          />
                          <button
                            onClick={() => (
                              resetList(),
                              setSort(sort === "title" ? "default" : "title")
                            )}
                          >
                            原文标题
                            <ArrowUpDown />
                          </button>
                          <span>译文标题</span>
                          <span>类目</span>
                          <span>文件夹</span>
                          <span>操作</span>
                        </div>
                        {pageRows.map((p) => {
                          const rmInfo = paperRoadmapMap.get(p.id);
                          return (
                            <div
                              className={
                                "native-row paper-row " +
                                (selected.includes(p.id) ? "checked " : "") +
                                (rmInfo ? "has-roadmap" : "")
                              }
                              key={p.id}
                            >
                              <input
                                type="checkbox"
                                aria-label={"选中：" + p.title}
                                checked={selected.includes(p.id)}
                                onChange={(e) =>
                                  setSelected(
                                    e.target.checked
                                      ? [...selected, p.id]
                                      : selected.filter((id) => id !== p.id),
                                  )
                                }
                              />
                              <button
                                className="native-paper-title"
                                onClick={() => open(p)}
                              >
                                {p.availability === "reference" ? (
                                  <BookOpen size={16} aria-label="论文书目" />
                                ) : (
                                  <PdfMark />
                                )}
                                <span>{p.title}</span>
                              </button>
                              <span className="translated-title">
                                {titles[p.id] || p.translatedTitle || (
                                  <button
                                    onClick={() => translateTitle(p)}
                                    disabled={busyTitle.includes(p.id)}
                                  >
                                    {busyTitle.includes(p.id)
                                      ? "翻译中…"
                                      : "翻译标题"}
                                  </button>
                                )}
                              </span>
                              <span className="paper-kind">
                                {p.kind ||
                                  (p.venue === "arXiv"
                                    ? "预印本"
                                    : p.venue
                                      ? "会议论文"
                                      : "PDF 文献")}
                              </span>
                              <span className="table-folder" title={p.folder}>
                                {p.folder.split(" / ").pop() || "未分类"}
                              </span>
                              <div className="row-actions">
                                <button
                                  className="row-read"
                                  onClick={() => open(p)}
                                >
                                  阅读
                                </button>
                                {starBtn(p)}
                                {rowMenu(p)}
                              </div>
                              {rmInfo && (
                                <div className="paper-roadmap-strip">
                                  <button
                                    type="button"
                                    className={
                                      "paper-roadmap-chip accent-" +
                                      rmInfo.stage.accent
                                    }
                                    onClick={() =>
                                      openRoadmapNode(
                                        rmInfo.roadmap.folder,
                                        p.id,
                                      )
                                    }
                                    title={`在研究路线图《${rmInfo.roadmap.title}》中定位`}
                                  >
                                    <Compass size={12} />
                                    <span>
                                      #
                                      {String(rmInfo.index + 1).padStart(
                                        2,
                                        "0",
                                      )}{" "}
                                      · {rmInfo.stage.title}
                                      {rmInfo.cluster &&
                                      rmInfo.cluster.title !==
                                        rmInfo.stage.title
                                        ? ` › ${rmInfo.cluster.title}`
                                        : ""}
                                    </span>
                                    <em>
                                      {ROLE_LABELS[rmInfo.node.role]} ·{" "}
                                      {PRIORITY_LABELS[rmInfo.node.priority]}
                                    </em>
                                  </button>
                                  {rmInfo.node.takeaway && (
                                    <span className="paper-roadmap-note">
                                      {rmInfo.node.takeaway}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )
                ) : (
                  <div className="empty">
                    <Search />
                    <h3>{query ? "没有匹配的文献" : "这里还没有文献"}</h3>
                    <p>
                      {query
                        ? "试试其他标题、作者或关键词。"
                        : view === "recent"
                          ? "打开一篇文献后，即可在此继续阅读。"
                          : view === "stars"
                            ? "点击文献旁的星标即可收藏。"
                            : "导入 PDF，开始阅读。"}
                    </p>
                  </div>
                )}
                {effectiveViewMode !== "roadmap" && (
                  <div className="pagination">
                    <span>共{filtered.length}条</span>
                    <button
                      disabled={currentPage <= 1}
                      aria-label="上一页文献"
                      onClick={() => setListPage(currentPage - 1)}
                    >
                      <ChevronLeft />
                    </button>
                    <b>{currentPage}</b>
                    <button
                      disabled={currentPage * perPage >= filtered.length}
                      aria-label="下一页文献"
                      onClick={() => setListPage(currentPage + 1)}
                    >
                      <ChevronRight />
                    </button>
                    <select
                      aria-label="每页数量"
                      value={perPage}
                      onChange={(e) => {
                        setPerPage(Number(e.target.value));
                        setListPage(1);
                      }}
                    >
                      {[10, 20, 50].map((n) => (
                        <option key={n} value={n}>
                          {n} 条/页
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
      {dialog === "roadmap-gen" && roadmapRootFolder && (
        <RoadmapGeneratorDialog
          folder={roadmapRootFolder}
          papers={roadmapFolderPapers}
          titles={titles}
          source={source}
          existing={boundRoadmap}
          close={() => setDialog("")}
          onGenerated={(draft) => {
            setDraftRoadmap(draft);
            setDialog("");
            setView("folder:" + draft.folder);
            setViewMode("roadmap");
            notify("路线图草稿已生成，请审阅并认可");
          }}
        />
      )}
      {(dialog === "settings" || dialog === "source") && (
        <SettingsModal
          initialTab={settingsTab}
          source={source}
          paperCount={papers.length}
          folderCount={folders.length}
          roadmaps={Object.values(roadmaps).filter(
            (r) => r.status === "approved",
          )}
          onSaveSource={(s) => setSource(s)}
          onRestoreRoadmapFolders={restoreRoadmapFolders}
          onRefreshCatalog={async () => {
            if (onRefreshCatalog) await onRefreshCatalog();
          }}
          notify={notify}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "import" && (
        <ImportDialog
          folders={folders}
          initial={folderView ? viewName : ""}
          close={() => setDialog("")}
          onImport={addFiles}
        />
      )}
      {(dialog === "folder" || dialog === "move") && (
        <Modal
          title={dialog === "folder" ? "新建文件夹" : "移动到文件夹"}
          onClose={() => setDialog("")}
        >
          <form
            className="dialog-body"
            onSubmit={(e) => {
              e.preventDefault();
              const name = field.trim();
              if (dialog === "folder") {
                if (!name || folders.includes(name)) {
                  setFolderError("请输入未使用的文件夹名称。");
                  return;
                }
                setState((s) => ({
                  ...s,
                  folders: Array.from(new Set([...s.folders, name])),
                }));
                library("folder:" + name);
              } else {
                const ids = target ? [target.id] : selected;
                setState((s) => ({
                  ...s,
                  moved: {
                    ...s.moved,
                    ...Object.fromEntries(ids.map((id) => [id, name])),
                  },
                }));
                setSelected([]);
                notify("已移动文献");
              }
              setDialog("");
            }}
          >
            {dialog === "folder" ? (
              <label>
                文件夹名称
                <input
                  autoFocus
                  required
                  maxLength={40}
                  value={field}
                  onChange={(e) => setField(e.target.value)}
                />
              </label>
            ) : (
              <label>
                保存到
                <select
                  value={field}
                  onChange={(e) => setField(e.target.value)}
                >
                  <option value="">未分类</option>
                  {folders.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              </label>
            )}
            {folderError && <p className="error">{folderError}</p>}
            <div className="dialog-actions">
              <button
                type="button"
                className="quiet-btn"
                onClick={() => setDialog("")}
              >
                取消
              </button>
              <button className="primary">
                {dialog === "folder" ? "创建" : "移动"}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === "remove" && target && (
        <Modal title="移出文献库" onClose={() => setDialog("")}>
          <div className="dialog-body">
            <p>移除《{target.title}》及其本地阅读记录？</p>
            <div className="dialog-actions">
              <button className="quiet-btn" onClick={() => setDialog("")}>
                取消
              </button>
              <button
                className="remove-btn"
                onClick={() => {
                  const id = target.id;
                  setOpenIds((old) => old.filter((x) => x !== id));
                  setState((s) => {
                    const visits = { ...s.visits };
                    delete visits[id];
                    return {
                      ...s,
                      removed: [...s.removed, id],
                      added: s.added.filter((p) => p.id !== id),
                      stars: s.stars.filter((x) => x !== id),
                      visits,
                    };
                  });
                  fileRemove(id).catch(() => {});
                  setDialog("");
                  notify("文献已移除");
                }}
              >
                移除
              </button>
            </div>
          </div>
        </Modal>
      )}
      {toast && (
        <div role="status" className="toast">
          <Check />
          {toast}
        </div>
      )}
    </div>
  );
}
