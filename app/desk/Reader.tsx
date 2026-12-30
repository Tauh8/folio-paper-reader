"use client";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Hand,
  TextCursor,
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  Maximize2,
  Minimize2,
  NotebookPen,
  FileText,
  Scan,
  Languages,
  Settings2,
  LoaderCircle,
  X,
  RefreshCw,
  ExternalLink,
  Compass,
  ArrowLeft,
  ArrowRight,
} from "lucide-react";
import { createPortal } from "react-dom";
import FolioSpark from "./FolioSpark";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import {
  type Paper,
  type Source,
  engineName,
  readLocal,
  saveLocal,
} from "./data";
import { locate, useDestination, type Destination } from "./Find";
import { openPdf } from "./pdfDocument";
import TranslationPane, { type CaptureMode } from "./TranslationPane";
import {
  ZoomControls,
  PageNavigation,
  PanelGrip,
  PanelWidthToggle,
  ReaderOutline,
} from "./ReaderControls";
import PdfPage, {
  type PdfScrollProgress,
  type ReaderNavigation,
} from "./PdfPage";
import type { PageStatus } from "./selectionLayer";
import AssistantChat from "./AssistantChat";
import PaperMarks, { type MarkApi } from "./PaperMarks";
import { segments } from "./marks";
import SelectionToolbar from "./SelectionToolbar";
import type { Excerpt } from "./selection";
import ReflowReader, {
  type PdfSelectionHint,
  type ReadViewMode,
  type ReflowNavigation,
} from "./ReflowReader";
import { useFullTextTranslation } from "./useFullTextTranslation";
import { getFullTextSnapshot, setFullTextDesiredView } from "./fullTextManager";
import type { MarkdownBlock } from "./pdfMarkdown";
import type { MarkdownLinkTarget } from "./markdownLinks";
import type { PdfPageLink } from "./pdfLinks";
import { openExternalUrl } from "./openExternal";
import type { RoadmapPosition } from "./roadmap";
import { PRIORITY_LABELS, ROLE_LABELS } from "./roadmap";
import { PaperRelationMetaSection } from "./PaperInspectorDialog";
import type { ScholarMetricKey, ScholarRankRecord } from "./easyscholar";
import type { LibraryState } from "./data";
import { isDesktopShell, postDesktopMessage } from "../../lib/desktop-bridge";
const pageLabels = {
  empty: "本页没有可选择的文本",
  details: "本页未识别到正文。可临时按原始顺序选取图表文字",
  original: "原始文本顺序",
  columns: "已识别双栏排版",
  body: "按版面顺序提取文本",
} satisfies Record<PageStatus["mode"], string>;

type Props = {
  paper: Paper;
  destination?: Destination;
  savedPage: number;
  initialTab: "translate" | "ask";
  source: Source;
  settings: () => void;
  controls: HTMLElement | null;
  showFolder: () => void;
  savePage: (n: number) => void;
  notify: (s: string) => void;
  roadmapContext?: RoadmapPosition | null;
  onOpenRoadmap?: (folder: string, paperId: string) => void;
  onOpenPaperById?: (paperId: string) => void;
  libraryState?: LibraryState;
  allPapers?: Paper[];
  titles?: Record<string, string>;
  scholarRecord?: ScholarRankRecord;
  scholarMetrics?: ScholarMetricKey[];
  scholarConfigured?: boolean;
  onUpdateLibrary?: (fn: (s: LibraryState) => LibraryState) => void;
  onOpenScholarSettings?: () => void;
};
export default function Reader(props: Props) {
  const { paper, showFolder } = props;
  if (paper.availability !== "reference") return <PdfReader {...props} />;
  return (
    <main className="flex-1 overflow-auto p-8">
      <article className="mx-auto max-w-2xl space-y-4 py-8">
        <p>
          {paper.venue} · {paper.year} · 论文书目
        </p>
        <h1 className="text-2xl font-semibold">{paper.title}</h1>
        {paper.authors && <p>{paper.authors}</p>}
        <p>本地暂无已核验的全文 PDF。</p>
        <div className="flex flex-wrap gap-5">
          <a
            className="underline"
            href={paper.sourceUrl}
            target="_blank"
            rel="noreferrer"
          >
            查看公开来源
          </a>
          {paper.proceedingsUrl && paper.proceedingsUrl !== paper.sourceUrl && (
            <a
              className="underline"
              href={paper.proceedingsUrl}
              target="_blank"
              rel="noreferrer"
            >
              会议论文目录
            </a>
          )}
          <button className="underline" onClick={showFolder}>
            返回文献文件夹
          </button>
          {props.roadmapContext && props.onOpenRoadmap && (
            <button
              className="underline"
              onClick={() =>
                props.onOpenRoadmap!(
                  props.roadmapContext!.roadmap.folder,
                  paper.id,
                )
              }
            >
              在研究路线图中定位（#{props.roadmapContext.index + 1} ·{" "}
              {props.roadmapContext.stage.title}）
            </button>
          )}
        </div>
      </article>
    </main>
  );
}
// Match the breakpoints where controls float on top of the document.
// Tiling windows should never bring a full-width sidebar over the PDF.
function readerSize() {
  if (window.matchMedia("(max-width: 800px)").matches) return "narrow";
  return window.matchMedia("(max-width: 1100px)").matches ? "medium" : "wide";
}
function subscribeScreen(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}

function PdfReader({
  destination,
  paper,
  savedPage,
  initialTab,
  source,
  settings,
  controls,
  savePage,
  notify,
  roadmapContext,
  onOpenRoadmap,
  onOpenPaperById,
  libraryState,
  allPapers,
  titles,
  scholarRecord,
  scholarMetrics,
  scholarConfigured,
  onUpdateLibrary,
  onOpenScholarSettings,
}: Props) {
  const size = useSyncExternalStore(subscribeScreen, readerSize, () => "wide");
  const narrow = size === "narrow";
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(savedPage),
    [reload, setReload] = useState(0),
    [loadError, setLoadError] = useState("");
  const [session] = useState(() =>
    readLocal("tab." + paper.id, {
      zoom: 1,
      smart: true,
      outline: true,
      panel: "auto" as "auto" | "open" | "closed",
      tab: initialTab as "ask" | "translate" | "info" | "notes",
      readView: "pdf" as ReadViewMode,
    }),
  );
  const [initialFullText] = useState(() => getFullTextSnapshot(paper.id));
  const initialInFullText =
    initialFullText.desiredView !== "pdf" &&
    initialFullText.phase === "ready" &&
    !!initialFullText.document;
  const savedReadView = useRef<ReadViewMode>(
    session.readView === "split" || session.readView === "bilingual"
      ? session.readView
      : "pdf",
  );
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    const saved = readLocal<number>("reader.splitRatio", 0.48);
    return Number.isFinite(saved) && saved >= 0.3 && saved <= 0.7
      ? saved
      : 0.48;
  });
  const [mode, setMode] = useState(() =>
    readLocal<string>("mode." + paper.id, "read") === "focus"
      ? "focus"
      : "read",
  );
  const [zoom, setZoom] = useState(session.zoom),
    [smart, setSmart] = useState(session.smart),
    [wideOutline, setWideOutline] = useState(session.outline),
    [overlayOutline, setOverlayOutline] = useState(false),
    [widePanel, setWidePanel] = useState<typeof session.panel>(
      initialTab === "ask" && !narrow
        ? "open"
        : initialInFullText && session.tab === "translate"
          ? "closed"
          : session.panel,
    ),
    [overlayPanel, setOverlayPanel] = useState<typeof session.panel>(
      initialTab === "ask" && narrow
        ? "open"
        : initialInFullText && session.tab === "translate"
          ? "closed"
          : "auto",
    ),
    [tab, setTab] = useState<typeof session.tab>(
      initialTab === "ask"
        ? "ask"
        : initialInFullText && session.tab === "translate"
          ? "ask"
          : session.tab,
    ),
    [layout, setLayout] = useState<PageStatus | null>(null);
  const outline = size === "wide" ? wideOutline : overlayOutline;
  const setOutline = size === "wide" ? setWideOutline : setOverlayOutline;
  const panel = narrow ? overlayPanel : widePanel;
  const setPanel = narrow ? setOverlayPanel : setWidePanel;
  const [noteHost, setNoteHost] = useState<HTMLDivElement | null>(null);
  const aside =
    mode !== "focus" && (panel === "open" || (panel === "auto" && !narrow));
  const [excerpt, setExcerpt] = useState<Excerpt>({
    text: "",
    runs: [],
    anchors: [],
    page: savedPage,
  });
  const {
    text: picked,
    runs: pickedRuns,
    anchors,
    page: selectionPage,
  } = excerpt;
  const [capture, setCapture] = useState<CaptureMode>("replace");
  const [pendingPage, setPendingPage] = useState(0);
  const [attachment, setAttachment] = useState<Excerpt | null>(null);
  const [tool, setTool] = useState<"select" | "pan" | "pen" | "eraser">(
    "select",
  );
  const [autoTranslate, setAuto] = useState(() =>
    readLocal("reader.autoTranslate", true),
  );
  const [marginHidden, setMarginHidden] = useState(() =>
    readLocal("reader.hideMargin", false),
  );
  const [marginNotesCount, setMarginNotesCount] = useState(0);
  function toggleMarginHidden(next: boolean) {
    setMarginHidden(next);
    try {
      saveLocal("reader.hideMargin", next);
    } catch {
      /* Session only */
    }
  }
  const [manual, setManual] = useState(false);
  const [pdfSelectionHint, setPdfSelectionHint] =
    useState<PdfSelectionHint | null>(null);
  const selectionSeq = useRef(0);
  const [menu, setMenu] = useState<{
    selection: Excerpt;
    backwards: boolean;
  } | null>(null);
  function toggleTranslate() {
    setAuto(!autoTranslate);
    setManual(false);
    try {
      saveLocal("reader.autoTranslate", !autoTranslate);
    } catch {
      notify("此窗口暂时无法保存偏好");
    }
  }
  function ask(selected: Excerpt = excerpt) {
    if (mode === "focus") switchMode("read");
    setAttachment(selected);
    setTab("ask");
    setPanel("open");
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLTextAreaElement>(".composer textarea")
        ?.focus(),
    );
  }
  function selectOnly(selected: Excerpt) {
    setExcerpt(selected);
    setCapture("replace");
    setManual(false);
  }
  const markApi = useRef<MarkApi>(null);
  const navigation = useRef<ReaderNavigation>(null);
  const reflowNav = useRef<ReflowNavigation>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  type JumpPoint = { page: number; fraction?: number; reflowTop?: number };
  const [jumpHist, setJumpHist] = useState<{
    pid: string;
    back: JumpPoint[];
    forward: JumpPoint[];
  }>({ pid: paper.id, back: [], forward: [] });
  const jumpBack = jumpHist.pid === paper.id ? jumpHist.back : [];
  const jumpForward = jumpHist.pid === paper.id ? jumpHist.forward : [];
  const backJumpLabel = jumpBack.length
    ? `第 ${jumpBack[jumpBack.length - 1].page} 页`
    : undefined;
  const fullText = useFullTextTranslation({
    doc,
    paper,
    currentPage: page,
    source,
    notify,
    onCacheComplete: () => {
      if (savedReadView.current !== "pdf") {
        const targetView = savedReadView.current;
        savedReadView.current = "pdf";
        setFullTextDesiredView(paper.id, targetView);
        setWidePanel((p) => (tab === "translate" ? "closed" : p));
        setOverlayPanel((p) => (tab === "translate" ? "closed" : p));
        if (tab === "translate") setTab("ask");
      }
    },
    onTranslationComplete: (view) => {
      if (view !== "pdf") {
        if (tab === "translate") {
          setTab("ask");
          setWidePanel("closed");
          setOverlayPanel("closed");
        }
        if (size !== "wide" && wideOutline) {
          setWideOutline(false);
        }
        notify(
          view === "split"
            ? "全文翻译已完成，已切换至左右对照视图"
            : "全文翻译已完成，已切换至逐段中英对照视图",
        );
      }
    },
  });
  const requestedView: ReadViewMode = fullText.desiredView;
  const readView: ReadViewMode =
    requestedView !== "pdf" && fullText.isComplete ? requestedView : "pdf";
  const pendingReadView: "split" | "bilingual" | null =
    requestedView !== "pdf" && !fullText.isComplete ? requestedView : null;
  const hideSelectionTranslate = readView !== "pdf";
  const effectiveTab =
    hideSelectionTranslate && tab === "translate" ? "ask" : tab;

  const ftTextPct =
    fullText.progress.totalTranslatable > 0
      ? fullText.progress.translatedCount >= fullText.progress.totalTranslatable
        ? 100
        : Math.min(
            99,
            Math.floor(
              (fullText.progress.translatedCount /
                fullText.progress.totalTranslatable) *
                100,
            ),
          )
      : 0;
  const ftFormulasPending =
    fullText.phase === "translating" &&
    fullText.progress.translatedCount >= fullText.progress.totalTranslatable &&
    fullText.progress.formulaTotal > 0 &&
    fullText.progress.formulaDone < fullText.progress.formulaTotal;
  const ftBarPct = Math.max(
    4,
    fullText.phase === "extracting"
      ? fullText.progress.totalPages > 0
        ? Math.min(
            99,
            Math.floor(
              (fullText.progress.parsedPages / fullText.progress.totalPages) *
                100,
            ),
          )
        : 6
      : ftFormulasPending
        ? Math.min(
            99,
            Math.floor(
              (fullText.progress.formulaDone / fullText.progress.formulaTotal) *
                100,
            ),
          )
        : fullText.progress.totalTranslatable > 0
          ? ftTextPct
          : 6,
  );

  useEffect(() => {
    try {
      saveLocal("tab." + paper.id, {
        zoom,
        smart,
        outline: wideOutline,
        panel: widePanel,
        tab,
        readView: fullText.cacheChecked ? readView : savedReadView.current,
      });
    } catch {}
  }, [
    paper.id,
    zoom,
    smart,
    wideOutline,
    widePanel,
    tab,
    readView,
    fullText.cacheChecked,
  ]);
  function changeReadView(next: ReadViewMode) {
    savedReadView.current = "pdf";
    setMenu(null);
    if (next === "pdf") {
      if (pendingReadView) fullText.pause();
      else fullText.setDesiredView("pdf");
      return;
    }
    if (fullText.isComplete) {
      fullText.setDesiredView(next);
      if (tab === "translate") {
        setTab("ask");
        setWidePanel("closed");
        setOverlayPanel("closed");
      }
      if (next === "split" && size !== "wide" && wideOutline) {
        setWideOutline(false);
      }
      return;
    }
    fullText.start(next);
  }
  function updateSplit(ratio: number, persist: boolean) {
    const clamped = Math.max(
      0.3,
      Math.min(0.7, Math.round(ratio * 1000) / 1000),
    );
    setSplitRatio(clamped);
    if (persist) {
      try {
        saveLocal("reader.splitRatio", clamped);
      } catch {
        /* Session only */
      }
    }
  }
  function handlePdfScrollProgress(pos: PdfScrollProgress) {
    if (readView === "split") {
      reflowNav.current?.syncFromPdf(pos);
    }
  }
  function handleSyncPdfScroll(targetPage: number, fraction: number) {
    if (readView === "split") {
      navigation.current?.scrollFraction?.(targetPage, fraction);
    }
  }
  function jumpFromReflow(targetPage: number, fraction?: number) {
    reflowNav.current?.holdSync(900);
    if (readView === "bilingual") {
      fullText.setDesiredView("split");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          reflowNav.current?.holdSync(900);
          navigation.current?.go(targetPage, fraction, true);
        });
      });
    } else {
      navigation.current?.go(targetPage, fraction, true);
    }
  }
  async function locateFromReflow(
    targetPage: number,
    quote: string,
    fraction?: number,
  ) {
    if (!doc) return;
    reflowNav.current?.holdSync(1000);
    if (readView === "bilingual") {
      fullText.setDesiredView("split");
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }
    if (!quote.trim()) {
      reflowNav.current?.holdSync(900);
      navigation.current?.go(targetPage, fraction, true);
      return;
    }
    try {
      const target = await locate(paper.id, targetPage, quote, true);
      reflowNav.current?.holdSync(900);
      showCitation({ from: destination, target, keepReflow: true });
    } catch {
      reflowNav.current?.holdSync(900);
      navigation.current?.go(targetPage, fraction, true);
    }
  }
  function askFromBlock(block: MarkdownBlock) {
    ask({
      text: block.text,
      page: block.page,
      runs: [],
      anchors: [],
    });
  }
  const copy = (s: string) =>
    navigator.clipboard
      .writeText(s)
      .then(() => notify("已复制"))
      .catch(() => notify("请选中文字后复制。"));
  useEffect(() => {
    const ctrl = new AbortController();
    let loaded: PDFDocumentProxy | undefined;
    openPdf({ id: paper.id, pdfUrl: paper.pdfUrl }, ctrl.signal)
      .then((d) => {
        loaded = d;
        if (ctrl.signal.aborted) {
          void d.destroy();
          return;
        }
        setDoc(d);
        setPage((n) => Math.max(1, Math.min(n, d.numPages)));
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          setLoadError("无法打开这篇 PDF，请检查网络或重新导入文件。");
      });
    return () => {
      ctrl.abort();
      void loaded?.destroy();
    };
  }, [paper.id, paper.pdfUrl, reload]);

  function go(n: number, fraction?: number, syncReflow = true) {
    if (!doc) return;
    const next = Math.max(1, Math.min(doc.numPages, Math.round(n) || 1));
    setPage(next);
    savePage(next);
    if (!syncReflow) {
      reflowNav.current?.holdSync(900);
    }
    navigation.current?.go(next, fraction, !syncReflow);
    if (syncReflow && readView !== "pdf") {
      reflowNav.current?.goPage(next, true);
    }
    if (narrow) setPanel("auto");
  }
  const [citation, showCitation] = useState<{
    from: Destination | undefined;
    target: Destination;
    keepReflow?: boolean;
  }>();
  const activeCitation =
    citation && citation.from === destination ? citation : undefined;
  useDestination(
    activeCitation ? activeCitation.target : destination,
    !!doc,
    (n, fraction) => go(n, fraction, !activeCitation?.keepReflow),
  );
  function captureJumpPoint(): JumpPoint {
    const pos = navigation.current?.currentPosition?.();
    const curPage = pos?.page ?? page;
    const reflowTop =
      readView !== "pdf" ? reflowNav.current?.currentScrollTop?.() : undefined;
    return {
      page: curPage,
      fraction: pos?.fraction,
      reflowTop,
    };
  }
  function pushJumpOrigin(origin: JumpPoint) {
    setJumpHist((prev) => {
      const back = prev.pid === paper.id ? prev.back : [];
      const last = back[back.length - 1];
      if (
        last &&
        last.page === origin.page &&
        Math.abs((last.fraction ?? 0) - (origin.fraction ?? 0)) < 0.04 &&
        Math.abs((last.reflowTop ?? 0) - (origin.reflowTop ?? 0)) < 40
      ) {
        return { pid: paper.id, back, forward: [] };
      }
      return {
        pid: paper.id,
        back: [...back.slice(-29), origin],
        forward: [],
      };
    });
  }
  function restoreJumpPoint(pt: JumpPoint) {
    if (!doc) return;
    const targetPage = Math.max(
      1,
      Math.min(doc.numPages, Math.round(pt.page) || 1),
    );
    setPage(targetPage);
    savePage(targetPage);
    if (readView !== "pdf" && typeof pt.reflowTop === "number") {
      reflowNav.current?.holdSync(900);
      reflowNav.current?.restoreScrollTop?.(pt.reflowTop);
      if (readView === "split") {
        navigation.current?.go(targetPage, pt.fraction, true);
      }
    } else {
      navigation.current?.go(targetPage, pt.fraction);
      if (readView !== "pdf") {
        reflowNav.current?.goPage(targetPage, true);
      }
    }
  }
  function goBackJump() {
    if (!jumpBack.length) return;
    const prev = jumpBack[jumpBack.length - 1];
    const current = captureJumpPoint();
    setJumpHist({
      pid: paper.id,
      back: jumpBack.slice(0, -1),
      forward: [...jumpForward.slice(-29), current],
    });
    restoreJumpPoint(prev);
  }
  function goForwardJump() {
    if (!jumpForward.length) return;
    const next = jumpForward[jumpForward.length - 1];
    const current = captureJumpPoint();
    setJumpHist({
      pid: paper.id,
      back: [...jumpBack.slice(-29), current],
      forward: jumpForward.slice(0, -1),
    });
    restoreJumpPoint(next);
  }
  function jumpFromOutline(n: number, fraction?: number) {
    const origin = captureJumpPoint();
    if (origin.page !== n || typeof fraction === "number") {
      pushJumpOrigin(origin);
    }
    go(n, fraction);
  }
  function handlePdfLink(link: PdfPageLink) {
    const { target } = link;
    if (target.kind === "external") {
      const opened = openExternalUrl(target.url);
      if (!opened) notify("无法打开该链接");
      return;
    }
    if (target.kind === "action") {
      if (target.action === "GoBack") {
        goBackJump();
        return;
      }
      if (target.action === "GoForward") {
        goForwardJump();
        return;
      }
      if (!doc) return;
      const origin = captureJumpPoint();
      let targetPage = page;
      if (target.action === "FirstPage") targetPage = 1;
      else if (target.action === "LastPage") targetPage = doc.numPages;
      else if (target.action === "NextPage")
        targetPage = Math.min(doc.numPages, page + 1);
      else if (target.action === "PrevPage") targetPage = Math.max(1, page - 1);
      if (targetPage !== origin.page) pushJumpOrigin(origin);
      go(targetPage);
      return;
    }
    if (!doc) return;
    const origin = captureJumpPoint();
    const targetPage = Math.max(1, Math.min(doc.numPages, target.page));
    if (
      origin.page !== targetPage ||
      Math.abs((origin.fraction ?? 0) - (target.y ?? 0)) > 0.08
    ) {
      pushJumpOrigin(origin);
    }
    setPage(targetPage);
    savePage(targetPage);
    navigation.current?.go(targetPage, target.y, true);
    navigation.current?.flashJump?.(targetPage, target.y);
    if (readView !== "pdf") {
      reflowNav.current?.goTarget?.(
        {
          label: `第 ${targetPage} 页`,
          page: targetPage,
          y: target.y,
        },
        true,
      );
    }
    if (narrow) setPanel("auto");
  }
  function handleReflowJumpTarget(target: MarkdownLinkTarget) {
    const origin = captureJumpPoint();
    const targetPage = doc
      ? Math.max(1, Math.min(doc.numPages, target.page))
      : target.page;
    pushJumpOrigin(origin);
    setPage(targetPage);
    savePage(targetPage);
    reflowNav.current?.holdSync(900);
    reflowNav.current?.goTarget?.({ ...target, page: targetPage }, true);
    if (readView === "split") {
      navigation.current?.go(targetPage, target.y, true);
      navigation.current?.flashJump?.(targetPage, target.y);
    }
  }
  async function goToSource(page: number, quote?: string) {
    if (!doc || page < 1 || page > doc.numPages) {
      notify("引用页超出文献范围");
      return;
    }
    const origin = captureJumpPoint();
    if (origin.page !== page || !!quote) {
      pushJumpOrigin(origin);
    }
    if (!quote) {
      go(page);
      return;
    }
    try {
      const target = await locate(paper.id, page, quote, true);
      showCitation({ from: destination, target });
    } catch {
      go(page);
      notify("未能唯一核对引文，已打开对应页");
    }
  }
  function switchMode(next: string) {
    setMode(next);
    try {
      saveLocal("mode." + paper.id, next);
    } catch {}
    setTool("select");
    setMenu(null);
  }
  const focusKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      (e.target instanceof Element &&
        e.target.closest("input,textarea,select,[contenteditable=true]")) ||
      document.querySelector(
        'dialog[open],.desk-popover[data-open="true"],.selection-toolbar',
      )
    )
      return;
    const backShortcut =
      (e.altKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowLeft") ||
      (e.metaKey && !e.altKey && !e.ctrlKey && e.key === "[");
    if (backShortcut && jumpBack.length > 0) {
      e.preventDefault();
      goBackJump();
      return;
    }
    const forwardShortcut =
      (e.altKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowRight") ||
      (e.metaKey && !e.altKey && !e.ctrlKey && e.key === "]");
    if (forwardShortcut && jumpForward.length > 0) {
      e.preventDefault();
      goForwardJump();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (
      e.key.toLowerCase() === "f" ||
      (e.key === "Escape" && mode === "focus")
    ) {
      e.preventDefault();
      switchMode(mode === "focus" ? "read" : "focus");
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => focusKey(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  function onSelection(excerpt: Excerpt) {
    const s = excerpt.text;
    if (tool !== "select" || !s) return;
    if (s.length > 16000) {
      notify("选段过长，请分段选择。");
      return;
    }
    if (!excerpt.anchors.length) return;
    const sel = window.getSelection();
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    setMenu({
      selection: excerpt,
      backwards:
        !!range &&
        sel?.focusNode === range.startContainer &&
        sel.focusOffset === range.startOffset,
    });
    if (capture === "locked" && tab === "translate") return;
    const merge = capture === "append" && picked && tab === "translate";
    const text = merge ? picked + " " + s : s;
    if (text.length > 16000) {
      notify("选段过长，请分段选择。");
      return;
    }
    setManual(false);
    selectionSeq.current += 1;
    setPdfSelectionHint({
      text: s,
      page: excerpt.page,
      y: excerpt.anchors[0]?.rect[1],
      seq: selectionSeq.current,
    });
    setExcerpt(
      merge
        ? {
            text,
            page: selectionPage,
            anchors: [...anchors, ...excerpt.anchors],
            runs: [
              ...pickedRuns,
              { text: " ", font: "serif", scale: 1 },
              ...excerpt.runs,
            ],
          }
        : excerpt,
    );
    if (autoTranslate && tab === "info" && !hideSelectionTranslate)
      setTab("translate");
    // Other selection actions must not silently replace a quote already
    // attached to an unsent question.
  }
  const selectedParts = useMemo(() => segments(anchors), [anchors]);
  function panelTools(expanded: boolean) {
    const allTools = [
      {
        id: "ask",
        name: "阅读助手",
        label: "问答",
        icon: <FolioSpark />,
      },
      {
        id: "translate",
        name: "划词翻译",
        label: "翻译",
        icon: <Languages />,
      },
      {
        id: "notes",
        name: "文档笔记",
        label: "笔记",
        icon: <NotebookPen />,
      },
      {
        id: "info",
        name: "文献信息",
        label: "信息",
        icon: <FileText />,
      },
    ] as const;
    return allTools
      .filter((t) => !(hideSelectionTranslate && t.id === "translate"))
      .map((t) => (
        <button
          key={t.id}
          title={t.name}
          aria-label={t.name}
          aria-pressed={expanded ? effectiveTab === t.id : undefined}
          aria-controls="reader-panel"
          aria-expanded={expanded}
          onClick={() => {
            setTab(t.id);
            setPanel("open");
          }}
        >
          {t.icon}
          <span>{t.label}</span>
        </button>
      ));
  }
  function clearExcerpt() {
    setCapture("replace");
    setExcerpt({ text: "", page, runs: [], anchors: [] });
    setMenu(null);
    setManual(false);
    window.getSelection()?.removeAllRanges();
  }
  return (
    <div className="reader" data-mode={mode}>
      <div className="reader-work">
        {controls &&
          createPortal(
            <>
              <button
                className={
                  "icon-btn" + (requestedView !== "pdf" ? " active" : "")
                }
                aria-label="全文翻译"
                aria-pressed={requestedView !== "pdf"}
                title="全文翻译"
                data-caption="全文翻译"
                onClick={() =>
                  changeReadView(requestedView !== "pdf" ? "pdf" : "split")
                }
              >
                <Languages />
              </button>
              <button
                className="icon-btn"
                aria-label={mode === "focus" ? "退出专注" : "专注阅读"}
                title={mode === "focus" ? "退出专注 (Esc)" : "专注阅读 (F)"}
                data-caption={mode === "focus" ? "退出专注" : "专注"}
                onClick={() => switchMode(mode === "focus" ? "read" : "focus")}
              >
                {mode === "focus" ? <Minimize2 /> : <Maximize2 />}
              </button>
            </>,
            controls,
          )}
        {outline && mode !== "focus" && (
          <ReaderOutline
            doc={doc}
            paper={paper}
            page={page}
            total={doc?.numPages ?? 0}
            go={jumpFromOutline}
            close={() => setOutline(false)}
          />
        )}
        <section className="document" data-view={readView}>
          <div
            ref={stageRef}
            className="document-stage"
            style={
              readView === "split"
                ? ({
                    "--split-ratio": `${splitRatio * 100}%`,
                  } as React.CSSProperties)
                : undefined
            }
          >
            <div className="pdf-stage" hidden={readView === "bilingual"}>
              <div className="doc-tools" role="group" aria-label="阅读工具栏">
                <button
                  className={
                    "tool " + (outline && mode !== "focus" ? "active" : "")
                  }
                  aria-label="文献大纲"
                  title="页面缩略图与大纲"
                  data-caption="大纲"
                  aria-expanded={outline && mode !== "focus"}
                  aria-controls={
                    outline && mode !== "focus" ? "reader-outline" : undefined
                  }
                  onClick={() => {
                    if (mode === "focus") switchMode("read");
                    setOutline(mode === "focus" || !outline);
                  }}
                >
                  <PanelLeft />
                </button>
                <i />
                <PageNavigation
                  page={page}
                  total={doc?.numPages || paper.pages}
                  ready={!!doc}
                  go={go}
                />
                {(jumpBack.length > 0 || jumpForward.length > 0) && (
                  <div
                    className="jump-history-nav"
                    role="group"
                    aria-label="跳转历史"
                  >
                    {jumpBack.length > 0 && (
                      <button
                        type="button"
                        className="jump-history-btn"
                        title={`返回${backJumpLabel ?? "上一处"} (Alt+←)`}
                        aria-label={`返回${backJumpLabel ?? "上一处"}`}
                        onClick={goBackJump}
                      >
                        <ArrowLeft size={13} />
                        <span>
                          {backJumpLabel ? `返回${backJumpLabel}` : "返回"}
                        </span>
                      </button>
                    )}
                    {jumpForward.length > 0 && (
                      <button
                        type="button"
                        className="jump-history-btn is-icon"
                        title="前进到下一处 (Alt+→)"
                        aria-label="前进到下一处"
                        onClick={goForwardJump}
                      >
                        <ArrowRight size={13} />
                      </button>
                    )}
                  </div>
                )}
                <i />
                <ZoomControls
                  zoom={zoom}
                  change={(next) => navigation.current?.zoom(next)}
                />
                <i />
                <button
                  className={"tool " + (tool === "select" ? "active" : "")}
                  aria-label="选择文本"
                  title="选择文本"
                  data-caption="划词"
                  aria-pressed={tool === "select"}
                  onClick={() => setTool("select")}
                >
                  <TextCursor />
                </button>
                <button
                  className={"tool " + (tool === "pan" ? "active" : "")}
                  aria-label="拖动页面"
                  title="拖动页面"
                  data-caption="抓手"
                  aria-pressed={tool === "pan"}
                  onClick={() => setTool("pan")}
                >
                  <Hand />
                </button>
                <i />
                <PaperMarks
                  noteHost={aside ? noteHost : null}
                  focus={mode === "focus"}
                  marginHidden={marginHidden}
                  onToggleMargin={toggleMarginHidden}
                  onMarginNotes={setMarginNotesCount}
                  openNotes={() => {
                    setPanel("open");
                    setTab("notes");
                  }}
                  ink={tool === "pen" || tool === "eraser" ? tool : false}
                  onDraw={(ink) => setTool(ink || "select")}
                  pid={paper.id}
                  page={page}
                  ready={!!doc}
                  api={markApi}
                  go={go}
                  notify={notify}
                />
                <button
                  className="tool"
                  aria-label="全屏阅读"
                  title="切换全屏阅读"
                  data-caption="全屏"
                  onClick={() => {
                    if (isDesktopShell()) {
                      postDesktopMessage("window.toggleFullscreen");
                      return;
                    }
                    if (document.fullscreenElement)
                      document
                        .exitFullscreen()
                        .catch(() => notify("无法退出全屏"));
                    else
                      document
                        .querySelector(".app-shell")
                        ?.requestFullscreen()
                        .catch(() => notify("当前环境不支持全屏"));
                  }}
                >
                  <Scan />
                </button>
              </div>
              {pendingReadView && (
                <div
                  className="fulltext-progress-banner"
                  role="status"
                  aria-live="polite"
                >
                  <div className="ftb-main">
                    <div className="ftb-head">
                      <span className="ftb-title">
                        {fullText.phase === "error" ||
                        (fullText.phase === "paused" && !source.configured) ? (
                          <span>{fullText.error || "全文翻译已暂停"}</span>
                        ) : (
                          <>
                            <LoaderCircle size={14} className="spin" />
                            <span>
                              {fullText.phase === "idle" ||
                              fullText.phase === "loading"
                                ? "正在准备全文翻译…"
                                : fullText.phase === "extracting"
                                  ? `正在解析排版与图表 (${fullText.progress.parsedPages}/${fullText.progress.totalPages} 页)`
                                  : ftFormulasPending
                                    ? `正在转换公式排版 (${fullText.progress.formulaDone}/${fullText.progress.formulaTotal})`
                                    : `正在全文翻译 (${fullText.progress.translatedCount}/${fullText.progress.totalTranslatable} 段 · ${ftTextPct}%)`}
                            </span>
                          </>
                        )}
                      </span>
                      <div className="ftb-actions">
                        {!source.configured && (
                          <button
                            type="button"
                            className="ftb-btn primary"
                            onClick={settings}
                          >
                            配置模型
                          </button>
                        )}
                        {(fullText.phase === "error" ||
                          (fullText.phase === "paused" &&
                            source.configured)) && (
                          <button
                            type="button"
                            className="ftb-btn primary"
                            onClick={fullText.resume}
                          >
                            重试
                          </button>
                        )}
                        <button
                          type="button"
                          className="ftb-btn"
                          onClick={() => changeReadView("pdf")}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                    {fullText.phase !== "error" && source.configured && (
                      <>
                        <div className="ftb-bar">
                          <div
                            className="ftb-bar-fill"
                            style={{
                              width: `${ftBarPct}%`,
                            }}
                          />
                        </div>
                        <p className="ftb-sub">
                          全文翻译完成后将自动打开
                          {pendingReadView === "split"
                            ? "对照阅读"
                            : "逐段双语"}
                          视图
                        </p>
                      </>
                    )}
                  </div>
                </div>
              )}
              {menu && tool === "select" && (
                <SelectionToolbar
                  {...menu}
                  auto={autoTranslate}
                  showTranslate={!hideSelectionTranslate}
                  toggle={toggleTranslate}
                  dismiss={() => setMenu(null)}
                  copy={() => void copy(menu.selection.text)}
                  markup={(style, color) => {
                    markApi.current?.markup(
                      style,
                      menu.selection.text,
                      segments(menu.selection.anchors),
                      color,
                    );
                    window.getSelection()?.removeAllRanges();
                  }}
                  note={() =>
                    markApi.current?.note(
                      "",
                      menu.selection.text,
                      segments(menu.selection.anchors),
                    )
                  }
                  translate={() => {
                    if (excerpt !== menu.selection && capture !== "append")
                      selectOnly(menu.selection);
                    if (mode === "focus") switchMode("read");
                    setManual(true);
                    setTab("translate");
                    setPanel("open");
                  }}
                  ask={() => ask(menu.selection)}
                />
              )}
              {doc ? (
                <PdfPage
                  doc={doc}
                  pid={paper.id}
                  pdfUrl={paper.pdfUrl}
                  start={page}
                  initialZoom={session.zoom}
                  smart={smart}
                  pan={tool === "pan"}
                  navigation={navigation}
                  onZoom={setZoom}
                  onSelection={onSelection}
                  onPendingPage={setPendingPage}
                  onPage={(n) => {
                    setPage(n);
                    savePage(n);
                  }}
                  onScrollProgress={handlePdfScrollProgress}
                  onLayout={setLayout}
                  onLink={handlePdfLink}
                />
              ) : (
                <div className="load-paper">
                  {loadError ? (
                    <>
                      <FileText size={32} />
                      <p>{loadError}</p>
                      <button
                        className="quiet-btn"
                        onClick={() => {
                          setLoadError("");
                          setReload((n) => n + 1);
                        }}
                      >
                        <RefreshCw size={15} />
                        重新加载
                      </button>
                    </>
                  ) : (
                    <>
                      <LoaderCircle className="spin" />
                      <p>正在打开 PDF…</p>
                    </>
                  )}
                </div>
              )}
              {(pendingPage > 0 ||
                !smart ||
                layout?.mode === "details" ||
                layout?.recognized ||
                roadmapContext ||
                (marginHidden && marginNotesCount > 0 && mode !== "focus")) && (
                <footer className="doc-foot">
                  {marginHidden && marginNotesCount > 0 && mode !== "focus" && (
                    <button
                      type="button"
                      className="layout-status margin-restore"
                      title="显示随文旁注与底部旁注条"
                      onClick={() => toggleMarginHidden(false)}
                    >
                      <NotebookPen size={13} />
                      显示旁注 ({marginNotesCount})
                    </button>
                  )}
                  {roadmapContext && (
                    <div className="reader-roadmap-nav">
                      <button
                        type="button"
                        className="reader-roadmap-pill"
                        onClick={() =>
                          onOpenRoadmap?.(
                            roadmapContext.roadmap.folder,
                            paper.id,
                          )
                        }
                        title={`返回研究路线图：${roadmapContext.roadmap.title}`}
                      >
                        <Compass size={12} />
                        <span>
                          路线图 #
                          {String(roadmapContext.index + 1).padStart(2, "0")}/
                          {roadmapContext.roadmap.nodes.length} ·{" "}
                          {roadmapContext.stage.title}
                        </span>
                      </button>
                      {onOpenPaperById && (
                        <div className="reader-roadmap-steps">
                          <button
                            type="button"
                            disabled={!roadmapContext.previous}
                            aria-label="路线图上一篇"
                            title={
                              roadmapContext.previous
                                ? `上一篇：${roadmapContext.previous.headline}`
                                : "已是路线图第一篇"
                            }
                            onClick={() =>
                              roadmapContext.previous &&
                              onOpenPaperById(roadmapContext.previous.paperId)
                            }
                          >
                            <ChevronLeft size={13} />
                          </button>
                          <button
                            type="button"
                            disabled={!roadmapContext.next}
                            aria-label="路线图下一篇"
                            title={
                              roadmapContext.next
                                ? `下一篇：${roadmapContext.next.headline}`
                                : "已是路线图最后一篇"
                            }
                            onClick={() =>
                              roadmapContext.next &&
                              onOpenPaperById(roadmapContext.next.paperId)
                            }
                          >
                            <ChevronRight size={13} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {pendingPage ? (
                    <span className="layout-status" role="status">
                      正在读取第 {pendingPage} 页 · Esc 取消
                    </span>
                  ) : !smart ? (
                    <button
                      className="layout-status"
                      title="恢复版面自动识别"
                      onClick={() => setSmart(true)}
                    >
                      原始顺序 · 恢复自动识别 <ChevronRight size={14} />
                    </button>
                  ) : layout?.mode === "details" ? (
                    <button
                      className="layout-status"
                      title={pageLabels.details}
                      onClick={() => setSmart(false)}
                    >
                      按原始顺序划词
                      <ChevronRight size={14} />
                    </button>
                  ) : (
                    <span
                      className="layout-status"
                      title={layout ? pageLabels[layout.mode] : undefined}
                    >
                      {layout?.recognized && "本地 OCR · "}
                      {layout ? pageLabels[layout.mode] : "正在解析页面…"}
                    </span>
                  )}
                </footer>
              )}
            </div>
            {readView === "split" && (
              <div
                className="split-grip"
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label="调整 PDF 与译文比例"
                title="拖动调整左右比例，双击恢复默认"
                onDoubleClick={() => updateSplit(0.48, true)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    updateSplit(
                      splitRatio + (e.key === "ArrowLeft" ? -0.04 : 0.04),
                      true,
                    );
                  }
                }}
                onPointerDown={(e) => {
                  if (e.button === 0)
                    e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  const box = stageRef.current?.getBoundingClientRect();
                  if (!box || box.width <= 0) return;
                  updateSplit((e.clientX - box.left) / box.width, false);
                }}
                onPointerUp={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                  const box = stageRef.current?.getBoundingClientRect();
                  if (!box || box.width <= 0) return;
                  updateSplit((e.clientX - box.left) / box.width, true);
                }}
              />
            )}
            {readView !== "pdf" && (
              <ReflowReader
                viewMode={readView}
                onChangeView={changeReadView}
                outlineOpen={outline && mode !== "focus"}
                onToggleOutline={() => {
                  if (mode === "focus") switchMode("read");
                  setOutline(mode === "focus" || !outline);
                }}
                document={fullText.document}
                phase={fullText.phase}
                error={fullText.error}
                prefs={fullText.prefs}
                streamingIds={fullText.streamingIds}
                progress={fullText.progress}
                currentPage={page}
                pdfSelection={pdfSelectionHint}
                source={source}
                navRef={reflowNav}
                canGoBack={jumpBack.length > 0}
                canGoForward={jumpForward.length > 0}
                backLabel={backJumpLabel}
                onGoBack={goBackJump}
                onGoForward={goForwardJump}
                onJumpTarget={handleReflowJumpTarget}
                onJumpPdf={jumpFromReflow}
                onSyncPdfScroll={handleSyncPdfScroll}
                onLocatePdf={(p, q, f) => void locateFromReflow(p, q, f)}
                onActivePage={(n) => {
                  setPage(n);
                  savePage(n);
                }}
                onAskBlock={askFromBlock}
                onCopyBlock={copy}
                onSettings={settings}
                onUpdatePrefs={fullText.updatePrefs}
                onPause={fullText.pause}
                onResume={fullText.resume}
                onReparse={fullText.reparse}
                onRetranslateAll={fullText.retranslateAll}
                onRetranslateBlock={fullText.retranslateBlock}
                onCopyMarkdown={fullText.copyMarkdown}
                onExportMarkdown={fullText.exportMarkdown}
              />
            )}
          </div>
        </section>
        {!aside && mode !== "focus" && (
          <nav className="reader-dock" aria-label="阅读工具">
            {panelTools(false)}
          </nav>
        )}
        <aside
          className="assistant-panel"
          id="reader-panel"
          aria-label="阅读助手"
          hidden={!aside}
        >
          <PanelGrip />
          <nav className="tool-rail" aria-label="阅读工具">
            <div className="folio-segment">{panelTools(true)}</div>
            <div className="tool-rail-actions">
              <PanelWidthToggle />
              <button
                type="button"
                title="收起助手"
                aria-label="收起助手"
                onClick={() => setPanel("closed")}
              >
                <X />
              </button>
            </div>
          </nav>
          {effectiveTab === "notes" && (
            <div ref={setNoteHost} className="reader-notes" />
          )}
          <TranslationPane
            active={
              aside && effectiveTab === "translate" && !hideSelectionTranslate
            }
            automatic={autoTranslate}
            toggleAutomatic={toggleTranslate}
            requested={manual}
            translate={() => setManual(true)}
            visible={effectiveTab === "translate" && !hideSelectionTranslate}
            source={source}
            excerpt={excerpt}
            parts={selectedParts}
            mode={capture}
            changeMode={setCapture}
            markApi={markApi}
            copy={copy}
            settings={settings}
            clear={clearExcerpt}
            locate={() => go(selectionPage, anchors[0]?.rect[1])}
            draw={() => {
              markApi.current?.startDrawing(picked);
              if (narrow) setPanel("auto");
            }}
            ask={() => ask()}
            openFullText={(nextView) => changeReadView(nextView)}
          />
          {effectiveTab === "info" ? (
            <div className="info-panel">
              <h3>{paper.title}</h3>
              <dl>
                <dt>作者</dt>
                <dd>{paper.authors || "未注明"}</dd>
                <dt>出版信息</dt>
                <dd>
                  {[paper.venue, paper.year || ""]
                    .filter(Boolean)
                    .join(" · ") || "未注明"}
                </dd>
                <dt>页数</dt>
                <dd>{doc?.numPages || paper.pages}</dd>
                <dt>文件夹</dt>
                <dd>{paper.folder || "未分类"}</dd>
                {roadmapContext && (
                  <>
                    <dt>研究路线图</dt>
                    <dd className="info-roadmap-box">
                      <div className="info-roadmap-head">
                        <strong>
                          #{String(roadmapContext.index + 1).padStart(2, "0")}{" "}
                          {roadmapContext.stage.title}
                        </strong>
                        <span>
                          {ROLE_LABELS[roadmapContext.node.role]} ·{" "}
                          {PRIORITY_LABELS[roadmapContext.node.priority]}
                        </span>
                      </div>
                      {roadmapContext.node.takeaway && (
                        <p>{roadmapContext.node.takeaway}</p>
                      )}
                      {onOpenRoadmap && (
                        <button
                          type="button"
                          className="info-roadmap-link"
                          onClick={() =>
                            onOpenRoadmap(
                              roadmapContext.roadmap.folder,
                              paper.id,
                            )
                          }
                        >
                          <Compass size={13} />
                          在路线图中定位
                        </button>
                      )}
                    </dd>
                  </>
                )}
                {paper.license && (
                  <>
                    <dt>许可</dt>
                    <dd>
                      <a
                        href={paper.licenseUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {paper.license}
                      </a>
                    </dd>
                  </>
                )}
              </dl>
              {paper.sourceUrl && (
                <a href={paper.sourceUrl} target="_blank" rel="noreferrer">
                  查看论文来源 <ExternalLink size={14} />
                </a>
              )}
              {libraryState && allPapers && onUpdateLibrary && (
                <PaperRelationMetaSection
                  paper={paper}
                  papers={allPapers}
                  state={libraryState}
                  titles={titles}
                  scholarRecord={scholarRecord}
                  scholarMetrics={scholarMetrics}
                  scholarConfigured={scholarConfigured}
                  onUpdateLibrary={onUpdateLibrary}
                  onOpenPaper={(p) => onOpenPaperById?.(p.id)}
                  onOpenScholarSettings={onOpenScholarSettings}
                  compact
                />
              )}
            </div>
          ) : null}
          <div className="chat-slot" hidden={effectiveTab !== "ask"}>
            <AssistantChat
              pid={paper.id}
              page={attachment?.page ?? page}
              ready={!!doc}
              quote={attachment?.text ?? ""}
              parts={attachment ? segments(attachment.anchors) : []}
              attach={!!attachment}
              include={() => ask()}
              canInclude={!!picked}
              detach={() => setAttachment(null)}
              go={goToSource}
              note={(t, q, s) => markApi.current?.note(t, q, s)}
              refresh={(ids) => markApi.current?.refresh(ids)}
              notify={notify}
            />
          </div>
          {(effectiveTab === "translate" || effectiveTab === "ask") && (
            <button
              className="panel-engine"
              onClick={settings}
              title="模型设置"
              aria-label={"模型设置，当前 " + engineName(source)}
            >
              <span>模型</span>
              <strong>{engineName(source) || "未配置"}</strong>
              <Settings2 />
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}
