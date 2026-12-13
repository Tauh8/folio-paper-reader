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
  PanelRight,
  Maximize2,
  Minimize2,
  NotebookPen,
  SlidersHorizontal,
  FileText,
  Scan,
  Columns2,
  Languages,
  Settings2,
  LoaderCircle,
  X,
  RefreshCw,
  ExternalLink,
  Compass,
} from "lucide-react";
import { createPortal } from "react-dom";
import Popover from "./Popover";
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
  ReaderOutline,
} from "./ReaderControls";
import PdfPage, { type ReaderNavigation } from "./PdfPage";
import type { PageStatus } from "./selectionLayer";
import AssistantChat from "./AssistantChat";
import PaperMarks, { type MarkApi } from "./PaperMarks";
import { segments } from "./marks";
import SelectionToolbar from "./SelectionToolbar";
import type { Excerpt } from "./selection";
import type { RoadmapPosition } from "./roadmap";
import { PRIORITY_LABELS, ROLE_LABELS } from "./roadmap";
import { isDesktopShell, postDesktopMessage } from "../../lib/desktop-bridge";
const pageLabels = {
  empty: "本页没有可选择的文本",
  details: "本页未识别到正文。关闭双栏优化，按原始顺序选取图表等文字",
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
const narrowReader = () => window.matchMedia("(max-width: 800px)").matches;
function subscribeScreen(update: () => void) {
  const query = window.matchMedia("(max-width: 800px)");
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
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
  showFolder,
  notify,
  roadmapContext,
  onOpenRoadmap,
  onOpenPaperById,
}: Props) {
  const narrow = useSyncExternalStore(
    subscribeScreen,
    narrowReader,
    () => false,
  );
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(savedPage),
    [reload, setReload] = useState(0),
    [loadError, setLoadError] = useState("");
  const [session] = useState(() =>
    readLocal("tab." + paper.id, {
      zoom: 1,
      smart: true,
      outline: typeof window !== "undefined" && window.innerWidth > 1150,
      panel: "auto" as "auto" | "open" | "closed",
      tab: initialTab as "ask" | "translate" | "info" | "notes",
    }),
  );
  const [mode, setMode] = useState(() => readLocal("mode." + paper.id, "read"));
  const [zoom, setZoom] = useState(session.zoom),
    [smart, setSmart] = useState(session.smart),
    [outline, setOutline] = useState(session.outline),
    [panel, setPanel] = useState<"auto" | "open" | "closed">(
      initialTab === "ask" ? "open" : session.panel,
    ),
    [tab, setTab] = useState<typeof session.tab>(
      initialTab === "ask" ? "ask" : session.tab,
    ),
    [layout, setLayout] = useState<PageStatus | null>(null);
  useEffect(() => {
    try {
      saveLocal("tab." + paper.id, { zoom, smart, outline, panel, tab });
    } catch {}
  }, [paper.id, zoom, smart, outline, panel, tab]);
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
    mode === "edit" ? "pen" : "select",
  );
  const [autoTranslate, setAuto] = useState(() =>
    readLocal("reader.autoTranslate", true),
  );
  const [manual, setManual] = useState(false);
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

  function go(n: number, fraction?: number) {
    if (!doc) return;
    const next = Math.max(1, Math.min(doc.numPages, Math.round(n) || 1));
    navigation.current?.go(next, fraction);
    if (narrow) setPanel("auto");
  }
  const [citation, showCitation] = useState<{
    from: Destination | undefined;
    target: Destination;
  }>();
  useDestination(
    citation && citation.from === destination ? citation.target : destination,
    !!doc,
    go,
  );
  async function goToSource(page: number, quote?: string) {
    if (!doc || page < 1 || page > doc.numPages) {
      notify("引用页超出文献范围");
      return;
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
    setTool(next === "edit" ? "pen" : "select");
    if (next === "ai") setPanel("open");
    if (next === "edit") setPanel("closed");
    if (next === "ai") setTab("ask");
    setMenu(null);
  }
  const focusKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.isComposing ||
      (e.target instanceof Element &&
        e.target.closest("input,textarea,select,[contenteditable=true]")) ||
      document.querySelector(
        'dialog[open],.desk-popover[data-open="true"],.selection-toolbar',
      )
    )
      return;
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
    if (autoTranslate && tab === "info") setTab("translate");
    // Other selection actions must not silently replace a quote already
    // attached to an unsent question.
  }
  const selectedParts = useMemo(() => segments(anchors), [anchors]);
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
                className="icon-btn"
                aria-label={mode === "focus" ? "退出专注" : "专注阅读"}
                title={mode === "focus" ? "退出专注 (Esc)" : "专注阅读 (F)"}
                onClick={() => switchMode(mode === "focus" ? "read" : "focus")}
              >
                {mode === "focus" ? <Minimize2 /> : <Maximize2 />}
              </button>
              <button
                className="icon-btn desktop-panel-toggle"
                title={aside ? "收起阅读助手" : "展开阅读助手"}
                aria-label="切换阅读助手"
                aria-expanded={aside}
                aria-controls="reader-panel"
                onClick={() => {
                  if (mode === "focus") switchMode("read");
                  setPanel(aside ? "closed" : "open");
                }}
              >
                <PanelRight />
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
            go={go}
            close={() => setOutline(false)}
          />
        )}
        <section className="document">
          <div className="doc-tools" role="group" aria-label="阅读工具栏">
            <button
              className={
                "tool " + (outline && mode !== "focus" ? "active" : "")
              }
              aria-label="文献大纲"
              title="页面缩略图与大纲"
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
              aria-pressed={tool === "select"}
              onClick={() => setTool("select")}
            >
              <TextCursor />
            </button>
            <button
              className={"tool " + (tool === "pan" ? "active" : "")}
              aria-label="拖动页面"
              title="拖动页面"
              aria-pressed={tool === "pan"}
              onClick={() => setTool("pan")}
            >
              <Hand />
            </button>
            <i />
            <PaperMarks
              noteHost={noteHost}
              ink={tool === "pen" || tool === "eraser" ? tool : false}
              onDraw={(ink) => setTool(ink || "select")}
              pid={paper.id}
              page={page}
              ready={!!doc}
              api={markApi}
              go={go}
              showFolder={showFolder}
              notify={notify}
            />
            <Popover
              label="阅读选项"
              className="reader-options"
              triggerClass="tool"
              trigger={<SlidersHorizontal />}
            >
              <label>
                阅读模式{" "}
                <select
                  className="reader-mode"
                  aria-label="阅读模式"
                  title="阅读模式"
                  value={mode}
                  onChange={(e) => switchMode(e.target.value)}
                >
                  <option value="read">标准阅读</option>
                  <option value="focus">专注阅读</option>
                  <option value="edit">批注编辑</option>
                  <option value="ai">AI 精读</option>
                </select>
              </label>
              <button
                className="tool"
                aria-label="全屏阅读"
                title="全屏阅读"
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
                全屏阅读
              </button>
              <button
                className={"tool smart " + (smart ? "active" : "")}
                title="自动识别左右栏并合并断行"
                aria-label="双栏优化"
                aria-pressed={smart}
                onClick={() => setSmart((active) => !active)}
              >
                <Columns2 />
                <span>双栏优化</span>
              </button>
              {layout && <small>{pageLabels[layout.mode]}</small>}
            </Popover>
          </div>
          {menu && tool === "select" && (
            <SelectionToolbar
              {...menu}
              auto={autoTranslate}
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
              onLayout={setLayout}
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
            layout?.mode === "details" ||
            layout?.recognized ||
            roadmapContext) && (
            <footer className="doc-foot">
              {roadmapContext && (
                <div className="reader-roadmap-nav">
                  <button
                    type="button"
                    className="reader-roadmap-pill"
                    onClick={() =>
                      onOpenRoadmap?.(roadmapContext.roadmap.folder, paper.id)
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
        </section>
        <aside
          className="assistant-panel"
          id="reader-panel"
          aria-label="阅读助手"
          hidden={!aside}
        >
          <PanelGrip />
          <nav className="tool-rail" aria-label="阅读工具">
            <div className="folio-segment">
              {(
                [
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
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  title={t.name}
                  aria-label={t.name}
                  aria-pressed={tab === t.id}
                  onClick={() => setTab(t.id)}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
            <button
              title="收起助手"
              aria-label="收起助手"
              onClick={() => setPanel("closed")}
            >
              <X />
            </button>
          </nav>
          {tab === "notes" && (
            <div ref={setNoteHost} className="reader-notes" />
          )}
          <TranslationPane
            active={aside && tab === "translate"}
            automatic={autoTranslate}
            toggleAutomatic={toggleTranslate}
            requested={manual}
            translate={() => setManual(true)}
            visible={tab === "translate"}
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
          />
          {tab === "info" ? (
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
            </div>
          ) : null}
          <div className="chat-slot" hidden={tab !== "ask"}>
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
          {(tab === "translate" || tab === "ask") && (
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
