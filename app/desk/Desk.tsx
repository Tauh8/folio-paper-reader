"use client";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  LibraryBig,
  AppWindowMac,
  Pencil,
  FileText,
  List,
  LayoutGrid,
  Table2,
  BookOpenCheck,
  Quote,
  Moon,
  Sun,
  FileSearch,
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
  Inbox,
  FolderInput,
  Trash2,
  ExternalLink,
  Compass,
  ArrowRight,
  Network,
  Tag,
  Tags,
  Link2,
  GraduationCap,
  CheckCircle2,
  Sparkles,
} from "lucide-react";
import {
  blank,
  libraryPapers,
  recordVisit,
  type Paper,
  type Catalog,
  type Source,
  type ReadingStatus,
  defaultSource,
  authorLabel,
  readLocal,
  saveLocal,
} from "./data";
import {
  DEFAULT_TABLE_COLUMN_PREFS,
  READING_STATUS_LABELS,
  addPaperTags,
  addSmartTagView,
  allTagsWithCounts,
  effectiveReadingStatus,
  matchesSmartTagView,
  normalizeTableColumnPrefs,
  normalizeVenue,
  paperTags,
  relatedPaperIds,
  removePaperTag,
  removeSmartTagView,
  setReadingStatus,
  tagColor,
  visibleTableColumns,
  type TableColumnPrefs,
} from "./libraryMeta";
import {
  DEFAULT_SCHOLAR_METRICS,
  fetchScholarConfig,
  formatScholarBadges,
  lookupScholarVenues,
  scholarCacheKey,
  scholarQueryName,
  scholarSortScore,
  type ScholarConfig,
  type ScholarRankRecord,
} from "./easyscholar";
import TableColumnPicker from "./TableColumnPicker";
import PaperInspectorDialog from "./PaperInspectorDialog";
import RelationGraph from "./RelationGraph";
import samples from "./papers.json";
import { useStoredRecord } from "./useStoredRecord";
import { streamAI } from "./translationStream";
import Recovery from "./Recovery";
import { renamePaper, trash } from "./organize";
import { issue, desktopStore, isSecondaryWindow } from "./workspace";
import Research, { type ResearchTab } from "./Research";
import { useResearch } from "./useResearch";
import Find, { type Destination } from "./Find";
import { importPdfs } from "./pdfDocument";
import { Modal, ImportDialog, RenamePaperDialog } from "./Dialogs";
import { UpdateCard } from "./Updates";
import SettingsModal, { type SettingsTab } from "./SettingsModal";
import Image from "next/image";
import Reader from "./Reader";
import DocumentTabs from "./DocumentTabs";
import FileActions, { FileLocation } from "./FileActions";
import { paperAbstract } from "./paperAbstract";
import FolderTree from "./FolderTree";
import { useFiling } from "./useFiling";
import { DirectoryBar, PaperMenu } from "./FileManager";
import { leaf } from "./filing";
import FolioSpark from "./FolioSpark";
import RoadmapView, { RoadmapGeneratorDialog } from "./RoadmapView";
import {
  PRIORITY_LABELS,
  ROLE_LABELS,
  findRoadmapForFolder,
  indexRoadmapPapers,
  orderedStages,
  stageFolderPath,
  type FolderRoadmap,
  type RoadmapStore,
} from "./roadmap";
import {
  decodeIncomingFile,
  openReaderWindow,
  handleTitlebarDoubleClick,
  handleTitlebarMouseDown,
  isMacLikePlatform,
  setDesktopTheme,
  subscribeDesktopEvents,
  type DesktopEvent,
  type UpdateState,
} from "../../lib/desktop-bridge";
import WindowControls from "./WindowControls";
type View = "all" | "recent" | "stars" | string;
const noRoadmaps: RoadmapStore = {};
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
  const [view, setView] = useState<View>("all"),
    [active, setActive] = useState(ready ? readRoute : ""),
    [initialTab, setInitialTab] = useState<"translate" | "ask">("translate"),
    [query, setQuery] = useState(""),
    [sort, setSort] = useState("default"),
    [sortDir, setSortDir] = useState<"asc" | "desc">("desc"),
    [statusFilter, setStatusFilter] = useState<"all" | ReadingStatus>("all"),
    [viewMode, setViewMode] = useState<
      "list" | "table" | "grid" | "graph" | "roadmap"
    >("list"),
    [tablePrefs, setTablePrefs] = useState<TableColumnPrefs>(() =>
      ready
        ? normalizeTableColumnPrefs(
            readLocal<Partial<TableColumnPrefs>>(
              "library.tableColumns",
              DEFAULT_TABLE_COLUMN_PREFS,
            ),
          )
        : DEFAULT_TABLE_COLUMN_PREFS,
    ),
    [scholarCfg, setScholarCfg] = useState<ScholarConfig | null>(null),
    [scholarMap, setScholarMap] = useState<Record<string, ScholarRankRecord>>(
      {},
    ),
    [scholarSyncing, setScholarSyncing] = useState(false),
    [batchTagInput, setBatchTagInput] = useState(""),
    [smartTagName, setSmartTagName] = useState(""),
    [smartTagPicked, setSmartTagPicked] = useState<string[]>([]),
    [draftRoadmap, setDraftRoadmap] = useState<FolderRoadmap | null>(null),
    [focusPaperId, setFocusPaperId] = useState(""),
    [menu, setMenu] = useState(""),
    [menuAt, setMenuAt] = useState({ x: 0, y: 0, alignRight: false }),
    [dialog, setDialog] = useState(""),
    [settingsTab, setSettingsTab] = useState<SettingsTab>("model"),
    [recursive, setRecursive] = useState(true),
    [target, setTarget] = useState<Paper | null>(null),
    [source, setSource] = useState<Source>(defaultSource),
    [mobileNav, setMobileNav] = useState(false),
    [toast, setToast] = useState("");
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
  const [readerControls, setReaderControls] = useState<HTMLDivElement | null>(
    null,
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 3200);
  }, []);
  const [storageError, setStorageError] = useState(() => issue());
  useEffect(() => {
    const sync = () => setStorageError(issue());
    window.addEventListener("folio-storage", sync);
    return () => window.removeEventListener("folio-storage", sync);
  }, []);
  const [dark, setDark] = useState(
    () => ready && readLocal<string>("theme", "light") === "dark",
  );
  const jobs = useResearch();
  const [update, setUpdate] = useState<UpdateState>();
  const [researchTab, setResearchTab] = useState<ResearchTab>("联合研究");
  const [choices, choose] = useState<string[]>([]);
  function research(start: ResearchTab, ids: string[]) {
    choose(ids);
    setMobileNav(false);
    setResearchTab(start);
    setMenu("");
    setDialog("research");
  }
  const [destination, setDestination] = useState<Destination>();
  const macKeys = ready ? isMacLikePlatform() : true;
  const modKey = macKeys ? "⌘" : "Ctrl+";
  const shiftModKey = macKeys ? "⇧⌘" : "Ctrl+Shift+";
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    setDesktopTheme(dark);
  }, [dark]);
  const [state, updateLibrary, saveLibrary] = useStoredRecord(
    "library",
    defaultState,
    ready,
    notify,
  );
  const [roadmaps, persistRoadmaps] = useStoredRecord(
    "roadmaps",
    noRoadmaps,
    ready,
    notify,
  );
  const papers = libraryPapers(state, catalog?.papers ?? samples);
  const byId = new Map(papers.map((p) => [p.id, p]));
  const validPaperIds = new Set(papers.map((p) => p.id));
  const allTags = allTagsWithCounts(state, papers);
  const scholarMetrics = scholarCfg?.metrics ?? DEFAULT_SCHOLAR_METRICS;
  const tableCols = visibleTableColumns(tablePrefs);
  const tableGridCols = `18px ${tableCols.map((c) => c.width).join(" ")} 110px`;
  const tableMinWidth =
    tableCols.length > 6
      ? 18 +
        110 +
        (tableCols.length + 2) * 10 +
        tableCols.reduce((sum, c) => sum + c.minPx, 0)
      : 0;

  function updateTablePrefs(next: TableColumnPrefs) {
    const normalized = normalizeTableColumnPrefs(next);
    setTablePrefs(normalized);
    try {
      saveLocal("library.tableColumns", normalized);
    } catch {}
  }

  async function syncScholarVenues(force = false) {
    const queries = Array.from(
      new Set(papers.map((p) => scholarQueryName(p.venue)).filter(Boolean)),
    );
    if (!queries.length) {
      if (force) notify("当前文献库暂无可查询的期刊或会议出处");
      return;
    }
    setScholarSyncing(true);
    try {
      const merged: Record<string, ScholarRankRecord> = {};
      const errs: string[] = [];
      for (let i = 0; i < queries.length; i += 25) {
        const batch = queries.slice(i, i + 25);
        const res = await lookupScholarVenues(batch, { force });
        Object.assign(merged, res.items);
        errs.push(...res.errors);
      }
      setScholarMap((prev) => ({ ...prev, ...merged }));
      if (force) {
        const found = Object.values(merged).filter((x) => x.found).length;
        notify(
          errs.length
            ? `已同步 ${found} 条期刊指标（${errs.length} 条未返回）`
            : `已同步 ${found} 条期刊/会议指标`,
        );
      }
    } catch (e) {
      if (force) notify((e as Error).message || "同步 EasyScholar 指标失败");
    } finally {
      setScholarSyncing(false);
    }
  }

  // Load EasyScholar config & cached metrics on startup; auto-query uncached venues when enabled.
  const venueSignature = Array.from(
    new Set(papers.map((p) => scholarQueryName(p.venue)).filter(Boolean)),
  )
    .sort()
    .join("|");
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    async function hydrateScholar() {
      try {
        const cfg = await fetchScholarConfig();
        if (cancelled) return;
        setScholarCfg(cfg);
        const queries = venueSignature ? venueSignature.split("|") : [];
        if (!queries.length) return;
        const cached = await lookupScholarVenues(queries.slice(0, 30), {
          cacheOnly: true,
        });
        if (cancelled) return;
        if (Object.keys(cached.items).length) {
          setScholarMap((prev) => ({ ...prev, ...cached.items }));
        }
        if (cfg.enabled && cfg.configured) {
          const misses = queries.filter((q) => !cached.items[q.toLowerCase()]);
          if (misses.length) {
            const fresh = await lookupScholarVenues(misses.slice(0, 30), {
              force: false,
            });
            if (!cancelled && Object.keys(fresh.items).length) {
              setScholarMap((prev) => ({ ...prev, ...fresh.items }));
            }
          }
        }
      } catch {
        /* EasyScholar backend optional in static preview */
      }
    }
    void hydrateScholar();
    return () => {
      cancelled = true;
    };
  }, [ready, venueSignature]);
  const paper = byId.get(active);
  const originalTitle =
    dialog === "rename-paper" && target
      ? (state.added.find((p) => p.id === target.id)?.title ??
        (catalog?.papers ?? samples).find((p) => p.id === target.id)?.title ??
        target.title)
      : "";
  // Opening a paper directly in a new window bypasses the in-window open()
  // action. Log the visit once without changing its saved page.
  const initialPaper = useRef(ready && isSecondaryWindow() ? active : "");
  const logOpen = useEffectEvent((id: string) =>
    updateLibrary((s) => recordVisit(s, id)),
  );
  useEffect(() => {
    if (paper?.id && paper.id === initialPaper.current) {
      initialPaper.current = "";
      logOpen(paper.id);
    }
  }, [paper?.id]);
  const windowTitle = paper?.title || "文献库";
  useEffect(() => {
    if (ready) document.title = windowTitle + " · Folio";
  }, [ready, windowTitle]);
  const filing = useFiling({
    state,
    catalog: catalog ?? { papers: samples, folders: [] },
    papers,
    path: view.startsWith("folder:") ? view.slice(7) : "",
    selected,
    select: setSelected,
    library,
    update: updateLibrary,
    renamePaper: (p) => begin("rename-paper", p),
    roadmaps,
    saveMaps: persistRoadmaps,
    draft: draftRoadmap,
    setDraft: setDraftRoadmap,
    source,
    settings: () => {
      setSettingsTab("model");
      setDialog("settings");
    },
    notify,
    reading: !!paper,
  });
  const { folders, actions } = filing;
  const openPapers = openIds
    .map((id) => byId.get(id))
    .filter((p): p is Paper => !!p);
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
    setDestination(undefined);
    setInitialTab(tab);
    setMenu("");
    setMobileNav(false);
    setActive(p.id);
    setRoute("read/" + encodeURIComponent(p.id));
    updateLibrary((s) => recordVisit(s, p.id));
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
  const revealId = useRef("");
  function showFolder(p: Paper) {
    const folder = p.folder ? "folder:" + p.folder : "unsorted";
    library(folder);
    const index = rowsFor(folder, "").findIndex((row) => row.id === p.id);
    if (index < 0) return;
    setListPage(Math.floor(index / perPage) + 1);
    revealId.current = p.id;
  }
  // Focus the matching title once without checking it for bulk actions.
  function revealTitle(id: string, button: HTMLButtonElement | null) {
    if (!button || revealId.current !== id) return;
    revealId.current = "";
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "center", inline: "nearest" });
  }
  function openRoadmapNode(folder: string, pid: string) {
    library("folder:" + folder);
    setViewMode("roadmap");
    setFocusPaperId(pid);
  }
  function star(p: Paper) {
    updateLibrary((s) => ({
      ...s,
      stars: s.stars.includes(p.id)
        ? s.stars.filter((x) => x !== p.id)
        : [...s.stars, p.id],
    }));
  }
  function toggleColumnSort(colId: string) {
    resetList();
    if (sort === colId) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSort(colId);
      setSortDir(
        colId === "title" || colId === "authors" || colId === "venue"
          ? "asc"
          : "desc",
      );
    }
  }
  function cycleStatus(p: Paper) {
    const cur = effectiveReadingStatus(state, p.id);
    const next: ReadingStatus =
      cur === "unread" ? "reading" : cur === "reading" ? "done" : "unread";
    updateLibrary((s) => setReadingStatus(s, [p.id], next));
  }
  function rowsFor(view: View, query: string) {
    const needle = query.toLowerCase().trim();
    const activeSmartView = view.startsWith("smart:")
      ? (state.smartTagViews ?? []).find((v) => v.id === view.slice(6))
      : undefined;
    const filtered = papers.filter((p) => {
      const viewOk =
        view === "all" ||
        (view === "recent" && !!state.visits[p.id]) ||
        (view === "stars" && state.stars.includes(p.id)) ||
        (view === "unsorted" && !p.folder) ||
        (view.startsWith("tag:") &&
          paperTags(state, p.id).includes(view.slice(4))) ||
        (!!activeSmartView &&
          matchesSmartTagView(state, p.id, activeSmartView)) ||
        view === "folder:" + p.folder ||
        (recursive &&
          view.startsWith("folder:") &&
          p.folder.startsWith(view.slice(7) + " / "));
      if (!viewOk) return false;
      if (
        statusFilter !== "all" &&
        effectiveReadingStatus(state, p.id) !== statusFilter
      ) {
        return false;
      }
      if (!needle) return true;
      return [
        p.title,
        titles[p.id] || p.translatedTitle || "",
        p.authors,
        p.venue,
        p.folder,
        p.year,
        ...paperTags(state, p.id),
        state.remarks?.[p.id] ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
    const dir = sortDir === "asc" ? 1 : -1;
    if (sort === "year") filtered.sort((a, b) => (a.year - b.year) * dir);
    else if (sort === "title")
      filtered.sort((a, b) => a.title.localeCompare(b.title) * dir);
    else if (sort === "authors")
      filtered.sort((a, b) => a.authors.localeCompare(b.authors) * dir);
    else if (sort === "venue")
      filtered.sort((a, b) => a.venue.localeCompare(b.venue) * dir);
    else if (sort === "pages")
      filtered.sort((a, b) => (a.pages - b.pages) * dir);
    else if (sort === "scholar")
      filtered.sort(
        (a, b) =>
          (scholarSortScore(scholarMap[scholarCacheKey(a.venue)]) -
            scholarSortScore(scholarMap[scholarCacheKey(b.venue)])) *
          dir,
      );
    else if (sort === "status") {
      const rank: Record<ReadingStatus, number> = {
        unread: 0,
        reading: 1,
        done: 2,
      };
      filtered.sort(
        (a, b) =>
          (rank[effectiveReadingStatus(state, a.id)] -
            rank[effectiveReadingStatus(state, b.id)]) *
          dir,
      );
    } else if (sort === "relations") {
      filtered.sort(
        (a, b) =>
          (relatedPaperIds(state, a.id, validPaperIds).length -
            relatedPaperIds(state, b.id, validPaperIds).length) *
          dir,
      );
    } else if (view === "recent" || sort === "recent")
      filtered.sort(
        (a, b) =>
          (state.visits[b.id]?.time || 0) - (state.visits[a.id]?.time || 0),
      );
    return filtered;
  }
  const filtered = rowsFor(view, query);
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
  const activeSmartViewObj = view.startsWith("smart:")
    ? (state.smartTagViews ?? []).find((v) => v.id === view.slice(6))
    : undefined;
  const viewName =
    view === "all"
      ? "我的文献"
      : view === "recent"
        ? "最近阅读"
        : view === "stars"
          ? "星标文献"
          : view === "unsorted"
            ? "未分类"
            : view.startsWith("tag:")
              ? `# ${view.slice(4)}`
              : view.startsWith("smart:")
                ? activeSmartViewObj?.name || "智能标签合集"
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
  const effectiveViewMode =
    viewMode === "roadmap" && !activeRoadmap ? "table" : viewMode;
  const compact = effectiveViewMode === "list";
  const selectAllPapers = useEffectEvent((e: KeyboardEvent) => {
    if (
      !paper &&
      effectiveViewMode !== "roadmap" &&
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === "a" &&
      !e.defaultPrevented &&
      !(
        e.target instanceof Element &&
        e.target.closest(
          "input:not([type=checkbox]),textarea,select,[contenteditable=true]",
        )
      )
    ) {
      e.preventDefault();
      setSelected(filtered.map((p) => p.id));
    }
  });
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      selectAllPapers(e);
      if (
        desktopStore() &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "f"
      ) {
        e.preventDefault();
        setDialog(e.shiftKey ? "fulltext" : "find");
        return;
      }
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
  const resume =
    view === "all" && !query && compact && currentPage === 1
      ? recent.filter((p) => p.availability !== "reference").slice(0, 3)
      : [];
  const paperRoadmapMap = useMemo(
    () => indexRoadmapPapers(roadmaps),
    [roadmaps],
  );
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
    updateLibrary((s) => {
      const moved = { ...s.moved },
        moveOrigins = { ...s.moveOrigins };
      for (const [pid, prev] of Object.entries(backup.moved)) {
        delete moveOrigins[pid];
        if (prev === null) delete moved[pid];
        else moved[pid] = prev;
      }
      const restoredPapers = libraryPapers(
        { ...s, moved, moveOrigins },
        catalog?.papers ?? samples,
      );
      const occupied = new Set(restoredPapers.map((p) => p.folder));
      const addedSet = new Set(backup.addedFolders);
      const nextFolders = s.folders.filter(
        (f) => !addedSet.has(f) || occupied.has(f),
      );
      return { ...s, folders: nextFolders, moved, moveOrigins };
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
    if (name === "move") {
      setMenu("");
      filing.move(p ?? undefined);
      return;
    }
    setDialog(name);

    setMenu("");
    setMobileNav(false);
  }
  async function addFiles(files: File[], folder: string, openFirst = false) {
    const { items, failed, duplicates } = await importPdfs(
      files,
      folder,
      !!catalog,
    );
    if (items.length) {
      updateLibrary((s) => ({ ...s, added: [...items, ...s.added] }));
      setQuery("");
      resetList();
      setView(folder ? "folder:" + folder : "all");
      if (openFirst) open(items[0]);
    }
    if (duplicates.length) {
      const ids = new Set(duplicates.map((p) => p.id));
      updateLibrary((s) => ({
        ...s,
        removed: s.removed.filter((id) => !ids.has(id)),
      }));
      if (openFirst && !items.length) open(duplicates[0]);
    }
    if (items.length || duplicates.length)
      notify(
        "已导入 " +
          items.length +
          " 篇文献" +
          (duplicates.length
            ? "，复用 " + duplicates.length + " 篇重复文献"
            : ""),
      );
    return failed;
  }
  const onDesktopEvent = useEffectEvent(async (envelope: DesktopEvent) => {
    if (envelope.event === "updates") return setUpdate(envelope.payload);
    if (envelope.event === "command") {
      switch (envelope.payload?.name) {
        case "open-settings":
          return begin("settings");
        case "open-import":
          return begin("import");
        case "focus-search":
          if (location.hash) setRoute("");
          setTimeout(() => search.current?.focus(), 50);
          return;
        case "go-home":
          return library("all");
        case "toggle-sidebar":
          return setSideFold((v) => !v);
        case "reload":
          return window.location.reload();
      }
    }
    if (envelope.event !== "import-files") return;
    const incoming = (envelope.payload?.files ?? [])
      .map(decodeIncomingFile)
      .filter((f): f is File => f !== null);
    if (!incoming.length) return;
    const failed = await addFiles(
      incoming,
      folderView ? view.slice(7) : "",
      envelope.payload?.openFirst !== false,
    );
    if (failed.length)
      notify(failed.map((f) => f.file.name + " · " + f.reason).join("；"));
  });
  useEffect(() => {
    if (ready)
      return subscribeDesktopEvents((event) => void onDesktopEvent(event));
  }, [ready]);
  function contextMenu(e: React.MouseEvent, p: Paper) {
    e.preventDefault();
    setMenuAt({ x: e.clientX, y: e.clientY, alignRight: false });
    setMenu(p.id);
  }
  const menuPaper = byId.get(menu);
  function rowMenu(p: Paper) {
    return (
      <div className="menu-host row-menu">
        <button
          className="icon-btn"
          aria-label={"更多操作：" + p.title}
          title="更多操作"
          aria-expanded={menu === p.id}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenuAt({ x: rect.right, y: rect.bottom + 3, alignRight: true });
            setMenu(menu === p.id ? "" : p.id);
          }}
        >
          <Ellipsis />
        </button>
      </div>
    );
  }
  function paperActions(p: Paper) {
    return (
      <PaperMenu at={menuAt}>
        <button onClick={() => open(p)}>
          <BookOpen />
          {p.availability === "reference" ? "查看书目信息" : "打开阅读"}
        </button>
        <button
          onClick={() => {
            setMenu("");
            openReaderWindow(p.id);
          }}
        >
          <AppWindowMac />
          在新窗口中打开
        </button>
        <button
          onClick={() => begin("inspector", p)}
          title="管理标签、阅读状态、备注与相关论文关联"
        >
          <Tag />
          标签与关联
        </button>
        <button
          onClick={() => {
            const cur = effectiveReadingStatus(state, p.id);
            const next: ReadingStatus = cur === "done" ? "unread" : "done";
            updateLibrary((s) => setReadingStatus(s, [p.id], next));
            setMenu("");
          }}
        >
          <CheckCircle2 />
          {effectiveReadingStatus(state, p.id) === "done"
            ? "标记为未读"
            : "标记为已读"}
        </button>
        <button
          onClick={() => begin("rename-paper", p)}
          title="重命名文献 (F2)"
        >
          <Pencil />
          重命名
        </button>
        {(compact || titles[p.id] || p.translatedTitle) && (
          <button
            disabled={busyTitle.includes(p.id)}
            onClick={() => {
              setMenu("");
              void translateTitle(p);
            }}
          >
            <Languages />
            {busyTitle.includes(p.id)
              ? "翻译中…"
              : titles[p.id] || p.translatedTitle
                ? "重新翻译标题"
                : "翻译标题"}
          </button>
        )}
        <button onClick={() => showFolder(p)} title={p.folder || "未分类"}>
          <Folder />
          显示所在文件夹
        </button>
        {p.availability !== "reference" && (
          <FileActions
            key={p.id}
            pid={p.id}
            close={() => setMenu("")}
            notify={notify}
          />
        )}
        {desktopStore() && (
          <>
            <button onClick={() => research("引用", [p.id])}>
              <Quote />
              复制或导出引用
            </button>
            <button onClick={() => research("研究笔记", [p.id])}>
              <BookOpenCheck />
              整理笔记
            </button>
          </>
        )}
        <button onClick={() => begin("move", p)}>
          <FolderInput />
          {selected.includes(p.id) && selected.length > 1
            ? "移动选中 " + selected.length + " 篇"
            : "移动到文件夹"}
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
      </PaperMenu>
    );
  }
  function starBtn(p: Paper) {
    return (
      <button
        data-caption="星标"
        className={"icon-btn star " + (state.stars.includes(p.id) ? "on" : "")}
        aria-label={
          (state.stars.includes(p.id) ? "取消星标：" : "添加星标：") + p.title
        }
        aria-pressed={state.stars.includes(p.id)}
        title={state.stars.includes(p.id) ? "取消星标" : "添加星标"}
        onClick={() => star(p)}
      >
        <Star />
      </button>
    );
  }
  function card(p: Paper, i: number, continuing = false) {
    const progress = Math.min(
      1,
      (state.visits[p.id]?.page || 0) / Math.max(p.pages, 1),
    );

    const art = coverNames[p.id]
      ? p.id
      : ["attention", "bert", "resnet"][i % 3];
    const rmInfo = paperRoadmapMap.get(p.id);
    return (
      <button
        key={p.id}
        data-paper-id={p.id}
        ref={continuing ? undefined : (element) => revealTitle(p.id, element)}
        title={p.title}
        className={
          "shelf-card" + (selected.includes(p.id) ? " filing-checked" : "")
        }
        {...filing.drag(p)}
        onContextMenu={(e) => contextMenu(e, p)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) {
            filing.check(
              p,
              event.shiftKey && !continuing,
              !selected.includes(p.id),
              filtered,
            );
          } else open(p);
        }}
      >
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
          {!continuing && rmInfo && (
            <span
              className={"card-roadmap-badge accent-" + rmInfo.stage.accent}
              title={`路线图：${rmInfo.roadmap.title}`}
            >
              <Compass size={11} />#{String(rmInfo.index + 1).padStart(2, "0")}{" "}
              · {rmInfo.stage.title}
            </span>
          )}
          <h3>{p.title}</h3>
          {continuing ? (
            <>
              <p>
                第 {state.visits[p.id].page} 页
                {p.pages > 0 && "，共 " + p.pages + " 页"}
              </p>
              <i
                aria-hidden="true"
                style={{
                  background:
                    "conic-gradient(var(--green) " +
                    progress * 360 +
                    "deg, var(--line) 0)",
                }}
              />
            </>
          ) : (
            <>
              <p>
                {authorLabel(p)}
                <span className="dot-sep">·</span>
                {p.availability === "reference"
                  ? "论文书目"
                  : state.visits[p.id]
                    ? "读至第 " + state.visits[p.id].page + " 页"
                    : p.pages + " 页"}
              </p>
              {(() => {
                const badges = formatScholarBadges(
                  scholarMap[scholarCacheKey(p.venue)],
                  scholarMetrics,
                ).slice(0, 2);
                const ptags = paperTags(state, p.id).slice(0, 2);
                if (!badges.length && !ptags.length) return null;
                return (
                  <div className="card-badges-strip">
                    {badges.map((b) => (
                      <span
                        key={b.key}
                        className={`scholar-pill tone-${b.tone}`}
                      >
                        {b.label}
                      </span>
                    ))}
                    {ptags.map((t) => (
                      <span
                        key={t}
                        className="paper-tag-chip"
                        style={
                          {
                            "--tag-color": tagColor(state, t),
                          } as React.CSSProperties
                        }
                      >
                        <i />
                        <span>{t}</span>
                      </span>
                    ))}
                  </div>
                );
              })()}
            </>
          )}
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
      className={"app-shell native folio " + (paper ? "reading" : "")}
    >
      <header
        className="app-header"
        onMouseDown={handleTitlebarMouseDown}
        onDoubleClick={handleTitlebarDoubleClick}
      >
        {!paper && (
          <button
            className="mobile-menu icon-btn"
            aria-label="打开导航"
            title="打开导航"
            onClick={() => setMobileNav(true)}
          >
            <Menu />
          </button>
        )}
        <button
          className="wordmark"
          aria-label="Folio 首页"
          title="我的文献"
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
        <DocumentTabs
          active={paper?.id ?? ""}
          papers={openPapers}
          recent={recent.find((p) => openIds.includes(p.id))}
          home={() => library(view)}
          open={open}
          close={(p, next) => {
            setOpenIds((ids) => ids.filter((id) => id !== p.id));
            if (active !== p.id) return;
            if (next) open(next);
            else library(view);
          }}
        />
        <div className="head-right">
          {!paper && (
            <button
              className="icon-btn"
              data-caption="新窗口"
              title="新建窗口"
              aria-label="新建窗口"
              onClick={() => openReaderWindow()}
            >
              <AppWindowMac />
            </button>
          )}
          {paper && (
            <>
              {paper.availability !== "reference" && (
                <FileLocation
                  key={paper.id}
                  pid={paper.id}
                  folder={paper.folder}
                  showFolder={() => showFolder(paper)}
                  notify={notify}
                />
              )}
              {starBtn(paper)}
              <div className="reader-controls" ref={setReaderControls} />
            </>
          )}
          {paper && desktopStore() && (
            <button
              className="icon-btn"
              aria-label="研究工作台"
              title="研究工作台"
              data-caption="工作台"
              onClick={() => research("联合研究", [paper.id])}
            >
              <BookOpenCheck />
            </button>
          )}
          <button
            className="icon-btn"
            aria-label={dark ? "切换浅色模式" : "切换深色模式"}
            title={dark ? "浅色模式" : "深色模式"}
            data-caption={dark ? "浅色" : "深色"}
            onClick={() => {
              setDark(!dark);
              try {
                saveLocal("theme", dark ? "light" : "dark");
              } catch {}
            }}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          {desktopStore() && paper?.availability !== "reference" && paper && (
            <button
              className="icon-btn"
              title={`文内查找 (${modKey}F)`}
              data-caption="查找"
              aria-label="文内查找"
              onClick={() => setDialog("find")}
            >
              <FileSearch />
            </button>
          )}
          {!paper && (
            <button
              type="button"
              className="head-settings-btn"
              aria-label="系统设置"
              title={`系统设置 (${modKey},)`}
              data-caption="设置"
              onClick={() => {
                setSettingsTab("model");
                setDialog("settings");
              }}
            >
              <Settings size={17} />
            </button>
          )}
        </div>
        <WindowControls />
      </header>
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
                title={sideFold ? "展开导航" : "收起导航"}
                onClick={() => setSideFold((active) => !active)}
              >
                <ChevronRight />
              </button>
              <div className="side-body">
                <h2>资料库</h2>
                {desktopStore() && (
                  <button
                    className="nav-item"
                    title={`全文检索 (${shiftModKey}F)`}
                    onClick={() => setDialog("fulltext")}
                  >
                    <FileSearch />
                    全文检索
                  </button>
                )}
                {navItem("all", "我的文献", <LibraryBig />)}
                {navItem("recent", "最近阅读", <Clock3 />)}
                {navItem("stars", "星标文献", <Star />)}
                {desktopStore() && (
                  <button
                    className="nav-item"
                    onClick={() => research("联合研究", selected)}
                  >
                    <BookOpenCheck />
                    研究工作台
                    {jobs.tasks.some((t) => t.status === "running") && (
                      <small>运行中</small>
                    )}
                  </button>
                )}
                <button
                  className="nav-item"
                  onClick={() => setDialog("recovery")}
                >
                  <Trash2 />
                  回收与备份
                </button>
                <div className="nav-section">
                  <div
                    className="side-label"
                    title="拖动文件夹到这里，移至顶层"
                    {...actions.drop("", true)}
                  >
                    我的文件夹
                    <button
                      className="tiny-btn"
                      title="新建顶层文件夹"
                      aria-label="新建顶层文件夹"
                      onClick={() => filing.create("")}
                    >
                      <Plus />
                    </button>
                  </div>
                  <button
                    className={
                      "nav-item unsorted" +
                      (view === "unsorted" ? " active" : "")
                    }
                    onClick={() => library("unsorted")}
                    {...actions.drop("")}
                  >
                    <Inbox />
                    <span>未分类</span>
                    <small>{filing.uncategorized}</small>
                  </button>
                  <FolderTree
                    ready={ready}
                    folders={folders}
                    active={view}
                    roadmapFolders={roadmapFolderSet}
                    actions={actions}
                  />
                </div>
                <div className="nav-section tag-sidebar-section">
                  <div className="side-label">
                    标签与合集
                    <button
                      type="button"
                      className="tiny-btn"
                      title="新建智能标签合集（多标签同时匹配）"
                      aria-label="新建智能标签合集"
                      onClick={() => {
                        setSmartTagName("");
                        setSmartTagPicked([]);
                        setDialog("new-smart-tag");
                      }}
                    >
                      <Plus />
                    </button>
                  </div>
                  {(state.smartTagViews ?? []).map((sv) => {
                    const count = papers.filter((p) =>
                      matchesSmartTagView(state, p.id, sv),
                    ).length;
                    return (
                      <div key={sv.id} className="smart-tag-row">
                        <button
                          type="button"
                          className={
                            "nav-item " +
                            (!paper && view === "smart:" + sv.id
                              ? "active"
                              : "")
                          }
                          title={`同时包含标签：${sv.tags.join(" + ")}`}
                          onClick={() => library("smart:" + sv.id)}
                        >
                          <Sparkles />
                          <span>{sv.name}</span>
                          <small>{count}</small>
                        </button>
                        <button
                          type="button"
                          className="smart-tag-del"
                          aria-label={`删除智能合集 ${sv.name}`}
                          title="删除该智能合集"
                          onClick={() => {
                            if (view === "smart:" + sv.id) library("all");
                            updateLibrary((s) => removeSmartTagView(s, sv.id));
                          }}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  })}
                  {allTags.length > 0 ? (
                    allTags.map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        className={
                          "nav-item " +
                          (!paper && view === "tag:" + t.name ? "active" : "")
                        }
                        onClick={() => library("tag:" + t.name)}
                      >
                        <i
                          className="tag-dot"
                          style={
                            { "--tag-color": t.color } as React.CSSProperties
                          }
                        />
                        <span>{t.name}</span>
                        <small>{t.count}</small>
                      </button>
                    ))
                  ) : (
                    <p className="sidebar-tag-empty">
                      右键论文或点表格标签列即可打标签
                    </p>
                  )}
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
            </aside>
          </>
        )}
        <main className="workspace">
          {paper ? (
            <Reader
              key={paper.id}
              controls={readerControls}
              paper={paper}
              showFolder={() => showFolder(paper)}
              destination={
                destination?.id === paper.id ? destination : undefined
              }
              savedPage={
                destination?.id === paper.id
                  ? destination.page
                  : state.visits[paper.id]?.page || 1
              }
              initialTab={initialTab}
              source={source}
              settings={() => {
                setSettingsTab("model");
                setDialog("settings");
              }}
              savePage={(n) =>
                updateLibrary((s) => recordVisit(s, paper.id, n))
              }
              notify={notify}
              roadmapContext={paperRoadmapMap.get(paper.id) ?? null}
              onOpenRoadmap={openRoadmapNode}
              onOpenPaperById={(pid) => {
                const targetPaper = papers.find((x) => x.id === pid);
                if (targetPaper) open(targetPaper);
              }}
              libraryState={state}
              allPapers={papers}
              titles={titles}
              scholarRecord={scholarMap[scholarCacheKey(paper.venue)]}
              scholarMetrics={scholarMetrics}
              scholarConfigured={!!scholarCfg?.configured}
              onUpdateLibrary={updateLibrary}
              onOpenScholarSettings={() => {
                setSettingsTab("library");
                setDialog("settings");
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
                      <div className="library-path">
                        <h1 title={viewName}>
                          {folderView ? leaf(viewName) : viewName}
                        </h1>
                        {folderView && !selected.length && desktopStore() && (
                          <button
                            className="select-action"
                            title="包含子文件夹中的本地 PDF"
                            onClick={() => {
                              const ids = papers
                                .filter(
                                  (p) =>
                                    p.availability !== "reference" &&
                                    (p.folder === activeFolderPath ||
                                      p.folder.startsWith(
                                        activeFolderPath + " / ",
                                      )),
                                )
                                .map((p) => p.id);
                              if (ids.length) research("联合研究", ids);
                              else notify("这个文件夹还没有本地 PDF");
                            }}
                          >
                            <MessagesSquare size={15} />
                            问这个文件夹
                          </button>
                        )}
                        {selected.length > 0 && desktopStore() && (
                          <button
                            className="select-action"
                            onClick={() => research("联合研究", selected)}
                          >
                            研究与引用
                          </button>
                        )}
                        {selected.length > 0 && (
                          <>
                            <button
                              className="select-action"
                              onClick={() => begin("move")}
                            >
                              移动选中 {selected.length} 篇
                            </button>
                            <button
                              className="select-action"
                              onClick={() => {
                                setBatchTagInput("");
                                setDialog("batch-tag");
                              }}
                            >
                              <Tags size={14} />
                              打标签
                            </button>
                            <button
                              className="select-action"
                              onClick={() => {
                                updateLibrary((s) =>
                                  setReadingStatus(s, selected, "done"),
                                );
                                notify(
                                  `已将 ${selected.length} 篇文献标记为已读`,
                                );
                              }}
                            >
                              <CheckCircle2 size={14} />
                              标为已读
                            </button>
                          </>
                        )}
                      </div>
                      <label className="search">
                        <Search />
                        <input
                          ref={search}
                          value={query}
                          onChange={(e) => {
                            resetList();
                            setQuery(e.target.value);
                          }}
                          placeholder="搜索标题、作者或年份"
                          aria-label="搜索文献"
                        />
                        {!query && <kbd>{macKeys ? "⌘ K" : "Ctrl K"}</kbd>}
                        {query && (
                          <button
                            className="tiny-btn"
                            aria-label="清除搜索"
                            title="清除搜索"
                            onClick={() => {
                              resetList();
                              setQuery("");
                            }}
                          >
                            <X />
                          </button>
                        )}
                      </label>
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
                          title="新建文件夹"
                          aria-label="新建文件夹"
                          onClick={() => filing.create(activeFolderPath)}
                        >
                          <Folder />
                          <span className="action-name">新建文件夹</span>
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
                    </div>
                    {resume.length > 0 && (
                      <section className="resume-strip" aria-label="继续阅读">
                        <h2>继续阅读</h2>
                        <div>{resume.map((p, i) => card(p, i, true))}</div>
                      </section>
                    )}
                    {(folderView || view === "all") && (
                      <DirectoryBar
                        key={view}
                        path={activeFolderPath}
                        folders={folders}
                        actions={actions}
                        recursive={recursive}
                        change={(v) => {
                          resetList();
                          setRecursive(v);
                        }}
                      />
                    )}
                    <div className="library-filters">
                      <h2>
                        文献<span aria-live="polite">{filtered.length}</span>
                      </h2>
                      <div
                        className="status-filter-strip"
                        role="group"
                        aria-label="按阅读状态筛选"
                      >
                        {(
                          [
                            ["all", "全部"],
                            ["unread", "未读"],
                            ["reading", "在读"],
                            ["done", "已读"],
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={statusFilter === id}
                            onClick={() => {
                              resetList();
                              setStatusFilter(id);
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {filing.undo}
                      {desktopStore() && (
                        <button
                          className="desk-control ai-file"
                          disabled={!filtered.length && !selected.length}
                          title="按照你的要求生成归档建议，确认后移动"
                          onClick={() =>
                            filing.beginAI(
                              selected.length ? filing.picked : filtered,
                              selected.length
                                ? "已选文献"
                                : query
                                  ? "搜索结果"
                                  : viewName,
                              activeFolderPath,
                            )
                          }
                        >
                          <FolioSpark />
                          AI 整理
                        </button>
                      )}
                      {effectiveViewMode === "table" && (
                        <TableColumnPicker
                          prefs={tablePrefs}
                          onChange={updateTablePrefs}
                        />
                      )}
                      <button
                        type="button"
                        className="desk-control"
                        disabled={scholarSyncing}
                        title={
                          scholarCfg?.configured
                            ? "立即刷新 EasyScholar 期刊/会议指标"
                            : "配置 EasyScholar SecretKey，在表格中展示 CCF/中科院分区与 IF"
                        }
                        onClick={() => {
                          if (scholarCfg?.configured && scholarCfg.enabled) {
                            void syncScholarVenues(true);
                          } else {
                            setSettingsTab("library");
                            setDialog("settings");
                          }
                        }}
                      >
                        <GraduationCap size={14} />
                        <span>
                          {scholarSyncing
                            ? "同步中…"
                            : scholarCfg?.configured
                              ? "刷新指标"
                              : "EasyScholar"}
                        </span>
                      </button>
                      <div className="menu-host">
                        <button
                          className="desk-control"
                          onClick={() => setMenu(menu === "sort" ? "" : "sort")}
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
                              scholar: "期刊等级",
                              relations: "关联数量",
                              recent: "最近阅读",
                            }).map(([v, t]) => (
                              <button
                                key={v}
                                onClick={() => {
                                  resetList();
                                  setSort(v);
                                  setSortDir(v === "title" ? "asc" : "desc");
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
                      <div
                        className="folio-segment"
                        role="group"
                        aria-label="文献视图"
                      >
                        {(
                          [
                            {
                              id: "list",
                              label: "列表视图",
                              short: "列表",
                              Icon: List,
                            },
                            {
                              id: "table",
                              label: "详细表格",
                              short: "表格",
                              Icon: Table2,
                            },
                            {
                              id: "grid",
                              label: "书架视图",
                              short: "书架",
                              Icon: LayoutGrid,
                            },
                            {
                              id: "graph",
                              label: "关系图谱",
                              short: "图谱",
                              Icon: Network,
                            },
                          ] as const
                        ).map(({ id, label, short, Icon }) => (
                          <button
                            key={id}
                            title={label}
                            aria-label={label}
                            aria-pressed={effectiveViewMode === id}
                            onClick={() => setViewMode(id)}
                          >
                            <Icon />
                            <span className="action-name">{short}</span>
                          </button>
                        ))}
                      </div>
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
                  effectiveViewMode === "graph" ? (
                    <RelationGraph
                      papers={filtered}
                      allPapers={papers}
                      state={state}
                      titles={titles}
                      scholarMap={scholarMap}
                      scholarMetrics={scholarMetrics}
                      scholarConfigured={!!scholarCfg?.configured}
                      onUpdateLibrary={updateLibrary}
                      onOpenPaper={(p) => open(p)}
                      onOpenScholarSettings={() => {
                        setSettingsTab("library");
                        setDialog("settings");
                      }}
                    />
                  ) : effectiveViewMode === "grid" ? (
                    <div className="shelf-grid grid-results">
                      {pageRows.map((p, i) => card(p, i))}
                    </div>
                  ) : compact ? (
                    <div className="table-scroller">
                      <div className="native-table compact-list">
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
                          <button onClick={() => toggleColumnSort("title")}>
                            标题
                            <ArrowUpDown />
                          </button>
                          <span className="list-venue">来源</span>
                          <span className="list-year">年份</span>
                          <span>操作</span>
                        </div>
                        {pageRows.map((p) => {
                          const rmInfo = paperRoadmapMap.get(p.id);
                          const badges = formatScholarBadges(
                            scholarMap[scholarCacheKey(p.venue)],
                            scholarMetrics,
                          ).slice(0, 2);
                          const ptags = paperTags(state, p.id).slice(0, 3);
                          return (
                            <div
                              className={
                                "native-row paper-row " +
                                (selected.includes(p.id) ? "checked " : "") +
                                (rmInfo ? "has-roadmap" : "")
                              }
                              key={p.id}
                              data-paper-id={p.id}
                              {...filing.drag(p)}
                              onClickCapture={(e) => {
                                if (
                                  (e.metaKey || e.ctrlKey || e.shiftKey) &&
                                  !(e.target as Element).closest(
                                    "input, .menu-host, .star, a",
                                  )
                                ) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  filing.check(
                                    p,
                                    e.shiftKey,
                                    !selected.includes(p.id),
                                    filtered,
                                  );
                                }
                              }}
                              onContextMenu={(e) => contextMenu(e, p)}
                            >
                              <input
                                type="checkbox"
                                aria-label={"选中：" + p.title}
                                checked={selected.includes(p.id)}
                                onChange={(e) =>
                                  filing.check(
                                    p,
                                    !!(e.nativeEvent as MouseEvent).shiftKey,
                                    e.target.checked,
                                    filtered,
                                  )
                                }
                              />
                              <button
                                ref={(element) => revealTitle(p.id, element)}
                                className="native-paper-title"
                                title={
                                  titles[p.id] || p.translatedTitle || p.title
                                }
                                onClick={() => open(p)}
                              >
                                <i className="list-glyph">
                                  {p.availability === "reference" ? (
                                    <BookOpen aria-label="论文书目" />
                                  ) : (
                                    <FileText aria-label="PDF" />
                                  )}
                                </i>
                                <span>
                                  {p.title}
                                  <small>
                                    {titles[p.id] ||
                                      p.translatedTitle ||
                                      authorLabel(p)}
                                    {p.availability === "reference" &&
                                      " · 仅书目"}
                                    {(badges.length > 0 ||
                                      ptags.length > 0) && (
                                      <span className="list-meta-badges">
                                        {badges.map((b) => (
                                          <span
                                            key={b.key}
                                            className={`scholar-pill tone-${b.tone}`}
                                          >
                                            {b.label}
                                          </span>
                                        ))}
                                        {ptags.map((t) => (
                                          <span
                                            key={t}
                                            className="paper-tag-chip"
                                            style={
                                              {
                                                "--tag-color": tagColor(
                                                  state,
                                                  t,
                                                ),
                                              } as React.CSSProperties
                                            }
                                          >
                                            <i />
                                            <span>{t}</span>
                                          </span>
                                        ))}
                                      </span>
                                    )}
                                  </small>
                                </span>
                              </button>
                              <span className="list-venue" title={p.venue}>
                                {p.venue || p.kind || "—"}
                              </span>
                              <span className="list-year">{p.year || "—"}</span>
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
                  ) : (
                    <div className="table-scroller">
                      <div
                        className="native-table custom-table"
                        style={
                          tableMinWidth > 0
                            ? { minWidth: `${tableMinWidth}px` }
                            : undefined
                        }
                      >
                        <div
                          className="native-row native-thead"
                          style={{ gridTemplateColumns: tableGridCols }}
                        >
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
                          {tableCols.map((col) =>
                            col.sortable ? (
                              <button
                                key={col.id}
                                type="button"
                                className={
                                  "sort-col" +
                                  (sort === col.id ? " active" : "")
                                }
                                onClick={() => toggleColumnSort(col.id)}
                              >
                                {col.label}
                                <ArrowUpDown />
                              </button>
                            ) : (
                              <span key={col.id}>{col.label}</span>
                            ),
                          )}
                          <span>操作</span>
                        </div>
                        {pageRows.map((p) => {
                          const rmInfo = paperRoadmapMap.get(p.id);
                          const sub = titles[p.id] || p.translatedTitle || "";
                          const nv = normalizeVenue(p.venue);
                          const badges = formatScholarBadges(
                            scholarMap[scholarCacheKey(p.venue)],
                            scholarMetrics,
                          );
                          const ptags = paperTags(state, p.id);
                          const st = effectiveReadingStatus(state, p.id);
                          const relCount = relatedPaperIds(
                            state,
                            p.id,
                            validPaperIds,
                          ).length;
                          const note = state.remarks?.[p.id] ?? "";
                          return (
                            <div
                              className={
                                "native-row paper-row " +
                                (selected.includes(p.id) ? "checked " : "") +
                                (rmInfo ? "has-roadmap" : "")
                              }
                              style={{ gridTemplateColumns: tableGridCols }}
                              key={p.id}
                              data-paper-id={p.id}
                              {...filing.drag(p)}
                              onClickCapture={(e) => {
                                if (
                                  (e.metaKey || e.ctrlKey || e.shiftKey) &&
                                  !(e.target as Element).closest(
                                    "input, .menu-host, .star, a",
                                  )
                                ) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  filing.check(
                                    p,
                                    e.shiftKey,
                                    !selected.includes(p.id),
                                    filtered,
                                  );
                                }
                              }}
                              onContextMenu={(e) => contextMenu(e, p)}
                            >
                              <input
                                type="checkbox"
                                aria-label={"选中：" + p.title}
                                checked={selected.includes(p.id)}
                                onChange={(e) =>
                                  filing.check(
                                    p,
                                    !!(e.nativeEvent as MouseEvent).shiftKey,
                                    e.target.checked,
                                    filtered,
                                  )
                                }
                              />
                              {tableCols.map((col) => {
                                if (col.id === "title") {
                                  return (
                                    <button
                                      key="title"
                                      ref={(element) =>
                                        revealTitle(p.id, element)
                                      }
                                      className="native-paper-title"
                                      title={sub || p.title}
                                      onClick={() => open(p)}
                                    >
                                      {p.availability === "reference" ? (
                                        <BookOpen
                                          size={16}
                                          aria-label="论文书目"
                                        />
                                      ) : (
                                        <PdfMark />
                                      )}
                                      <span className="table-title-stack">
                                        <span>{p.title}</span>
                                        {tablePrefs.bilingualTitle && sub && (
                                          <small className="table-title-sub">
                                            {sub}
                                          </small>
                                        )}
                                      </span>
                                    </button>
                                  );
                                }
                                if (col.id === "translatedTitle") {
                                  return (
                                    <span
                                      key="translatedTitle"
                                      className="translated-title"
                                    >
                                      {sub || (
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
                                  );
                                }
                                if (col.id === "authors") {
                                  return (
                                    <span
                                      key="authors"
                                      className="table-cell-text"
                                      title={p.authors}
                                    >
                                      {authorLabel(p)}
                                    </span>
                                  );
                                }
                                if (col.id === "venue") {
                                  return (
                                    <span
                                      key="venue"
                                      title={p.venue || "未注明"}
                                    >
                                      {p.venue ? (
                                        <span className="table-venue-pill">
                                          {nv?.display || p.venue}
                                        </span>
                                      ) : (
                                        <span className="table-cell-muted">
                                          —
                                        </span>
                                      )}
                                    </span>
                                  );
                                }
                                if (col.id === "scholar") {
                                  return (
                                    <div
                                      key="scholar"
                                      className="scholar-badge-row"
                                    >
                                      {badges.length > 0 ? (
                                        badges.map((b) => (
                                          <span
                                            key={b.key}
                                            className={`scholar-pill tone-${b.tone}`}
                                          >
                                            {b.label}
                                          </span>
                                        ))
                                      ) : !scholarCfg?.configured ? (
                                        <button
                                          type="button"
                                          className="scholar-setup-hint"
                                          onClick={() => {
                                            setSettingsTab("library");
                                            setDialog("settings");
                                          }}
                                        >
                                          配置指标
                                        </button>
                                      ) : (
                                        <span className="table-cell-muted">
                                          —
                                        </span>
                                      )}
                                    </div>
                                  );
                                }
                                if (col.id === "year") {
                                  return (
                                    <span key="year" className="table-num">
                                      {p.year || "—"}
                                    </span>
                                  );
                                }
                                if (col.id === "tags") {
                                  return (
                                    <div key="tags" className="table-tags-cell">
                                      {ptags.slice(0, 3).map((t) => (
                                        <button
                                          key={t}
                                          type="button"
                                          className="paper-tag-chip"
                                          style={
                                            {
                                              "--tag-color": tagColor(state, t),
                                            } as React.CSSProperties
                                          }
                                          title={`筛选标签：${t}`}
                                          onClick={() => library("tag:" + t)}
                                        >
                                          <i />
                                          <span>{t}</span>
                                        </button>
                                      ))}
                                      {ptags.length > 3 && (
                                        <span className="table-cell-muted">
                                          +{ptags.length - 3}
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        className="table-tag-add-btn"
                                        title="编辑标签与关联"
                                        aria-label={`编辑 ${p.title} 的标签`}
                                        onClick={() => begin("inspector", p)}
                                      >
                                        <Plus size={11} />
                                      </button>
                                    </div>
                                  );
                                }
                                if (col.id === "status") {
                                  return (
                                    <button
                                      key="status"
                                      type="button"
                                      className={`status-pill-btn is-${st}`}
                                      title="点击切换阅读状态（未读 → 在读 → 已读）"
                                      onClick={() => cycleStatus(p)}
                                    >
                                      {READING_STATUS_LABELS[st]}
                                    </button>
                                  );
                                }
                                if (col.id === "relations") {
                                  return (
                                    <button
                                      key="relations"
                                      type="button"
                                      className={
                                        "rel-count-btn" +
                                        (relCount > 0 ? " has-links" : "")
                                      }
                                      title="管理该论文的双向关联文献"
                                      onClick={() => begin("inspector", p)}
                                    >
                                      <Link2 size={11} />
                                      <span>
                                        {relCount > 0
                                          ? `${relCount} 篇`
                                          : "关联"}
                                      </span>
                                    </button>
                                  );
                                }
                                if (col.id === "kind") {
                                  return (
                                    <span key="kind" className="paper-kind">
                                      {p.kind ||
                                        (p.venue === "arXiv"
                                          ? "预印本"
                                          : p.venue
                                            ? "会议论文"
                                            : "PDF 文献")}
                                    </span>
                                  );
                                }
                                if (col.id === "folder") {
                                  return (
                                    <button
                                      key="folder"
                                      className="table-folder"
                                      title={
                                        "显示所在文件夹 · " +
                                        (p.folder || "未分类")
                                      }
                                      onClick={() =>
                                        library(
                                          p.folder
                                            ? "folder:" + p.folder
                                            : "unsorted",
                                        )
                                      }
                                    >
                                      {leaf(p.folder) || "未分类"}
                                    </button>
                                  );
                                }
                                if (col.id === "pages") {
                                  return (
                                    <span key="pages" className="table-num">
                                      {p.pages ? `${p.pages} 页` : "—"}
                                    </span>
                                  );
                                }
                                return (
                                  <button
                                    key="remark"
                                    type="button"
                                    className={
                                      "table-remark-btn" +
                                      (note ? "" : " empty")
                                    }
                                    title={note || "点击添加备注"}
                                    onClick={() => begin("inspector", p)}
                                  >
                                    {note || "添加备注…"}
                                  </button>
                                );
                              })}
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
                                <div
                                  className="paper-roadmap-strip"
                                  style={{ gridColumn: "1 / -1" }}
                                >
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
                {effectiveViewMode !== "roadmap" &&
                  effectiveViewMode !== "graph" && (
                    <div className="pagination">
                      <span>共{filtered.length}条</span>
                      <button
                        disabled={currentPage <= 1}
                        aria-label="上一页文献"
                        title="上一页文献"
                        onClick={() => setListPage(currentPage - 1)}
                      >
                        <ChevronLeft />
                      </button>
                      <b>{currentPage}</b>
                      <button
                        disabled={currentPage * perPage >= filtered.length}
                        aria-label="下一页文献"
                        title="下一页文献"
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
      {(dialog === "research" || dialog === "research-settings") && (
        <Research
          jobs={jobs}
          initial={researchTab}
          chosen={choices.filter((id) => byId.has(id))}
          papers={papers.map((p) =>
            titles[p.id] ? { ...p, translatedTitle: titles[p.id] } : p,
          )}
          source={source}
          close={() => setDialog("")}
          settings={() => {
            setSettingsTab("model");
            setDialog("research-settings");
          }}
          jump={(d) => {
            const p = byId.get(d.id);
            if (!p) return;
            if (p.id !== active) open(p);
            setDestination(d);
            setDialog("");
          }}
        />
      )}
      {(dialog === "fulltext" || dialog === "find") && (
        <Find
          papers={papers}
          paper={
            dialog === "find" && paper?.availability !== "reference"
              ? paper
              : undefined
          }
          close={() => setDialog("")}
          jump={(d) => {
            const p = byId.get(d.id);
            if (!p) return;
            if (p.id !== active) open(p);
            setDestination(d);
            setDialog("");
          }}
        />
      )}
      {storageError && (
        <div className="storage-alert" role="alert">
          {storageError}
          <button onClick={() => location.reload()}>重新载入</button>
        </div>
      )}
      {dialog === "recovery" && (
        <Recovery
          all={libraryPapers(
            { ...state, removed: [] },
            catalog?.papers ?? samples,
          )}
          state={state}
          update={updateLibrary}
          close={() => setDialog("")}
          forget={(id) => setOpenIds((ids) => ids.filter((x) => x !== id))}
        />
      )}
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
      {(dialog === "settings" || dialog === "research-settings") && (
        <SettingsModal
          update={update}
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
          onSyncScholar={syncScholarVenues}
          onScholarConfigChange={(cfg) => setScholarCfg(cfg)}
          notify={notify}
          onClose={() =>
            setDialog(dialog === "research-settings" ? "research" : "")
          }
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
      {!paper && menuPaper && paperActions(menuPaper)}
      {filing.overlays}
      {dialog === "rename-paper" && target && (
        <RenamePaperDialog
          key={target.id}
          title={target.title}
          original={originalTitle}
          close={() => setDialog("")}
          save={async (value) => {
            await saveLibrary((s) =>
              renamePaper(s, target, originalTitle, value),
            );
            notify(
              value.trim() === originalTitle ? "已恢复原标题" : "已重命名文献",
            );
          }}
        />
      )}
      {dialog === "inspector" && target && (
        <PaperInspectorDialog
          paper={byId.get(target.id) ?? target}
          papers={papers}
          state={state}
          titles={titles}
          scholarRecord={scholarMap[scholarCacheKey(target.venue)]}
          scholarMetrics={scholarMetrics}
          scholarConfigured={!!scholarCfg?.configured}
          onUpdateLibrary={updateLibrary}
          onOpenPaper={(p) => open(p)}
          onOpenScholarSettings={() => {
            setSettingsTab("library");
            setDialog("settings");
          }}
          onClose={() => setDialog("")}
        />
      )}
      {dialog === "batch-tag" && selected.length > 0 && (
        <Modal
          title={`为已选 ${selected.length} 篇文献打标签`}
          onClose={() => setDialog("")}
        >
          <div className="dialog-body">
            <p>
              输入标签名（多个标签可用逗号分隔），或点击下方已有标签快速添加或移除。
            </p>
            <input
              className="tag-modal-input"
              value={batchTagInput}
              onChange={(e) => setBatchTagInput(e.target.value)}
              placeholder="例如：精读, Baseline, NeurIPS"
              autoFocus
            />
            {allTags.length > 0 && (
              <div className="tag-modal-chips">
                {allTags.map((t) => {
                  const allHave = selected.every((id) =>
                    paperTags(state, id).includes(t.name),
                  );
                  return (
                    <button
                      key={t.name}
                      type="button"
                      className={"tag-pick-chip" + (allHave ? " active" : "")}
                      onClick={() => {
                        updateLibrary((s) =>
                          allHave
                            ? removePaperTag(s, selected, t.name)
                            : addPaperTags(s, selected, [t.name]),
                        );
                      }}
                    >
                      <i
                        className="tag-dot"
                        style={
                          { "--tag-color": t.color } as React.CSSProperties
                        }
                      />
                      <span>{t.name}</span>
                      {allHave && <Check size={12} />}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="dialog-actions">
              <button className="quiet-btn" onClick={() => setDialog("")}>
                关闭
              </button>
              <button
                className="primary"
                disabled={!batchTagInput.trim()}
                onClick={() => {
                  const tags = batchTagInput
                    .split(/[,，;；]+/)
                    .map((x) => x.trim())
                    .filter(Boolean);
                  if (tags.length) {
                    updateLibrary((s) => addPaperTags(s, selected, tags));
                    notify(
                      `已为 ${selected.length} 篇文献添加标签：${tags.join("、")}`,
                    );
                  }
                  setBatchTagInput("");
                  setDialog("");
                }}
              >
                添加标签
              </button>
            </div>
          </div>
        </Modal>
      )}
      {dialog === "new-smart-tag" && (
        <Modal title="新建智能标签合集" onClose={() => setDialog("")}>
          <div className="dialog-body">
            <p>
              选择多个标签后，系统会自动汇总<strong>同时包含</strong>
              这些标签的所有文献。
            </p>
            <input
              className="tag-modal-input"
              value={smartTagName}
              onChange={(e) => setSmartTagName(e.target.value)}
              placeholder="合集名称（如：待复现的核心方法）"
              autoFocus
            />
            {allTags.length > 0 ? (
              <div className="tag-modal-chips">
                {allTags.map((t) => {
                  const picked = smartTagPicked.includes(t.name);
                  return (
                    <button
                      key={t.name}
                      type="button"
                      className={"tag-pick-chip" + (picked ? " active" : "")}
                      onClick={() =>
                        setSmartTagPicked((old) =>
                          old.includes(t.name)
                            ? old.filter((x) => x !== t.name)
                            : [...old, t.name],
                        )
                      }
                    >
                      <i
                        className="tag-dot"
                        style={
                          { "--tag-color": t.color } as React.CSSProperties
                        }
                      />
                      <span>{t.name}</span>
                      {picked && <Check size={12} />}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="pme-hint">
                当前还没有标签，请先为文献打上标签后再创建智能合集。
              </p>
            )}
            <div className="dialog-actions">
              <button className="quiet-btn" onClick={() => setDialog("")}>
                取消
              </button>
              <button
                className="primary"
                disabled={!smartTagName.trim() || smartTagPicked.length === 0}
                onClick={() => {
                  updateLibrary((s) =>
                    addSmartTagView(s, smartTagName, smartTagPicked),
                  );
                  notify(`已创建智能标签合集「${smartTagName.trim()}」`);
                  setDialog("");
                }}
              >
                创建合集
              </button>
            </div>
          </div>
        </Modal>
      )}
      {dialog === "remove" && target && (
        <Modal title="移出文献库" onClose={() => setDialog("")}>
          <div className="dialog-body">
            <p>将《{target.title}》移至回收站？批注和阅读记录将保留。</p>
            <div className="dialog-actions">
              <button className="quiet-btn" onClick={() => setDialog("")}>
                取消
              </button>
              <button
                className="remove-btn"
                onClick={() => {
                  const id = target.id;
                  setOpenIds((old) => old.filter((x) => x !== id));
                  updateLibrary((s) => trash(s, [id]));
                  setDialog("");
                  notify("已移至回收站，可随时恢复");
                }}
              >
                移除
              </button>
            </div>
          </div>
        </Modal>
      )}
      {update && update.phase !== "idle" && (
        <UpdateCard
          state={update}
          working={
            !!busyTitle.length || jobs.tasks.some((t) => t.status === "running")
          }
        />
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
