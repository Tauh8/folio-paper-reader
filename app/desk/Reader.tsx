"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CircleMinus,
  CirclePlus,
  Hand,
  TextCursor,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  PanelLeft,
  PanelRight,
  ListTree,
  Star,
  FileText,
  Scan,
  Columns2,
  Languages,
  MessagesSquare,
  Settings2,
  Copy,
  Zap,
  LoaderCircle,
  X,
  RefreshCw,
  ExternalLink,
  Compass,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { type Paper, type Source, engineName, openPdf } from "./data";
import { useSelectionTranslation } from "./useSelectionTranslation";
import PdfPage, { type ReaderNavigation } from "./PdfPage";
import OriginalExcerpt from "./OriginalExcerpt";
import AssistantChat from "./AssistantChat";
import Markdown from "./Markdown";
import PaperMarks, { type MarkApi } from "./PaperMarks";
import { segments } from "./marks";
import type { Excerpt } from "./selection";
import type { FolderRoadmap, RoadmapNode, RoadmapStage } from "./roadmap";
import { PRIORITY_LABELS, ROLE_LABELS } from "./roadmap";
import { isDesktopShell, postDesktopMessage } from "../../lib/desktop-bridge";
export type ReaderRoadmapContext = {
  roadmap: FolderRoadmap;
  node: RoadmapNode;
  stage: RoadmapStage;
  index: number;
  previous?: RoadmapNode;
  next?: RoadmapNode;
};
type Props = {
  paper: Paper;
  savedPage: number;
  initialTab: "translate" | "ask";
  source: Source;
  settings: () => void;
  starred: boolean;
  toggleStar: () => void;
  showFolder: () => void;
  savePage: (n: number) => void;
  notify: (s: string) => void;
  roadmapContext?: ReaderRoadmapContext | null;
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
function PdfReader({
  paper,
  savedPage,
  initialTab,
  source,
  settings,
  starred,
  toggleStar,
  savePage,
  showFolder,
  notify,
  roadmapContext,
  onOpenRoadmap,
  onOpenPaperById,
}: Props) {
  const translationPanel = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(savedPage),
    [pageField, setPageField] = useState(String(savedPage)),
    [reload, setReload] = useState(0),
    [loadError, setLoadError] = useState("");
  const [zoom, setZoom] = useState(1),
    [smart, setSmart] = useState(true),
    [outline, setOutline] = useState(false),
    [aside, setAside] = useState(true),
    [mobilePanel, setMobilePanel] = useState(initialTab === "ask"),
    [tab, setTab] = useState<"translate" | "ask" | "info">(initialTab),
    [columns, setColumns] = useState(false),
    [hasText, setHasText] = useState(true);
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
  const [lang, setLang] = useState("简体中文"),
    [retry, setRetry] = useState(0);
  const [attach, setAttach] = useState(false);
  const [fragment, setFragment] = useState({ text: "", offset: 0, key: "" });
  const markApi = useRef<MarkApi>(null);
  const navigation = useRef<ReaderNavigation>(null);
  useLayoutEffect(() => {
    if (tab === "translate")
      translationPanel.current
        ?.querySelectorAll(".translation-scroll,.original-scroll")
        .forEach((el) => (el.scrollTop = 0));
  }, [picked, tab, retry]);
  const [locked, setLocked] = useState(false),
    [append, setAppend] = useState(false),
    [academic, setAcademic] = useState(false),
    [fontSize, setFontSize] = useState(14),
    [panelWidth, setPanelWidth] = useState(0),
    [pan, setPan] = useState(false);
  const lastPicked = useRef<{ s: string; t: number }>({ s: "", t: 0 });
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

  const { translationKey, translation, transErr, transBusy } =
    useSelectionTranslation(
      tab === "translate",
      source,
      lang,
      academic,
      picked,
      retry,
    );
  function go(n: number) {
    if (!doc) return;
    const next = Math.max(1, Math.min(doc.numPages, Math.round(n) || 1));
    navigation.current?.go(next);
    setPageField(String(next));
    setMobilePanel(false);
  }
  function onSelection(excerpt: Excerpt) {
    const s = excerpt.text;
    if (pan || (locked && tab === "translate")) return;
    const now = Date.now();
    if (lastPicked.current.s === s && now - lastPicked.current.t < 480) return;
    lastPicked.current = { s, t: now };
    const merge = append && picked && tab === "translate";
    const text = merge ? picked + " " + s : s;
    if (text.length > 16000) {
      notify("选段过长，请分段选择。");
      return;
    }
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
    setFragment({ text: "", offset: 0, key: "" });
    if (tab === "info") setTab("translate");
    setAside(true);
    setMobilePanel(true);
    if (tab === "ask") setAttach(true);
  }
  const selectedParts = useMemo(() => segments(anchors), [anchors]);
  function readTranslationSelection() {
    const sel = window.getSelection(),
      el = translationPanel.current?.querySelector(".translated");
    if (!sel?.rangeCount || !el) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(el);
    prefix.setEnd(range.startContainer, range.startOffset);
    setFragment({
      text: sel.toString().trim(),
      offset: prefix.toString().length,
      key: translationKey,
    });
  }
  const showPanel = () => {
    setAside(true);
    setMobilePanel(true);
  };
  return (
    <div className="reader">
      <div className="reader-work">
        {outline && (
          <aside className="outline">
            <div className="section-head">
              <h3>
                <ListTree />
                文献大纲
              </h3>
              <button
                className="icon-btn"
                onClick={() => setOutline(false)}
                aria-label="关闭大纲"
              >
                <X />
              </button>
            </div>
            <div className="outline-list">
              {(paper.outline.length
                ? paper.outline
                : Array.from({ length: doc?.numPages || 0 }, (_, i) => ({
                    title: "第 " + (i + 1) + " 页",
                    page: i + 1,
                    level: 1,
                  }))
              ).map((o, i) => (
                <button
                  key={i}
                  className={o.page === page ? "current" : ""}
                  style={{ paddingLeft: 12 + (Math.min(3, o.level) - 1) * 12 }}
                  onClick={() => {
                    go(o.page);
                    if (window.innerWidth < 900) setOutline(false);
                  }}
                >
                  {o.title}
                  <small>{o.page}</small>
                </button>
              ))}
            </div>
            {paper.sourceUrl && (
              <a href={paper.sourceUrl} target="_blank" rel="noreferrer">
                论文来源 <ExternalLink size={14} />
              </a>
            )}
          </aside>
        )}
        <section className="document">
          <div className="doc-tools">
            <button
              className={"tool " + (outline ? "active" : "")}
              aria-label="文献大纲"
              title="文献大纲"
              onClick={() => setOutline(!outline)}
            >
              <PanelLeft />
            </button>
            <i />
            <button
              className="zoom-val"
              title="恢复适宽"
              onClick={() => navigation.current?.zoom(1)}
            >
              {Math.round(zoom * 100)}% <ChevronDown />
            </button>
            <button
              className="icon-btn zoom-control"
              aria-label="缩小"
              disabled={zoom <= 0.35}
              onClick={() => navigation.current?.zoom(zoom - 0.15)}
            >
              <CircleMinus />
            </button>
            <button
              className="icon-btn zoom-control"
              aria-label="放大"
              disabled={zoom >= 4}
              onClick={() => navigation.current?.zoom(zoom + 0.15)}
            >
              <CirclePlus />
            </button>
            <i />
            <button
              className={"tool " + (pan ? "active" : "")}
              aria-label="拖动页面"
              title="拖动页面"
              onClick={() => {
                markApi.current?.stopDrawing();
                setPan(true);
              }}
            >
              <Hand />
            </button>
            <button
              className={"tool " + (!pan ? "active" : "")}
              aria-label="选择文本"
              title="选择文本"
              onClick={() => {
                markApi.current?.stopDrawing();
                setPan(false);
              }}
            >
              <TextCursor />
            </button>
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
                  document.exitFullscreen().catch(() => notify("无法退出全屏"));
                else
                  document
                    .querySelector(".app-shell")
                    ?.requestFullscreen()
                    .catch(() => notify("当前环境不支持全屏"));
              }}
            >
              <Scan />
            </button>
            <PaperMarks
              onDraw={() => setPan(false)}
              pid={paper.id}
              page={page}
              ready={!!doc}
              api={markApi}
              go={go}
              showFolder={showFolder}
              notify={notify}
            />
            <div className="grow" />
            <button
              className={"tool smart " + (smart ? "active" : "")}
              title="自动识别左右栏并合并断行"
              aria-pressed={smart}
              onClick={() => setSmart(!smart)}
            >
              <Columns2 />
              <span>双栏优化</span>
            </button>
            <button
              className={"icon-btn star " + (starred ? "on" : "")}
              aria-label={starred ? "取消星标" : "添加星标"}
              onClick={toggleStar}
            >
              <Star />
            </button>
            <button
              className="icon-btn desktop-panel-toggle"
              title="切换阅读助手"
              aria-label="切换阅读助手"
              onClick={() => {
                if (window.innerWidth <= 800) {
                  showPanel();
                } else setAside(!aside);
              }}
            >
              <PanelRight />
            </button>
          </div>
          {doc ? (
            <PdfPage
              doc={doc}
              pdfUrl={paper.pdfUrl}
              start={page}
              smart={smart}
              pan={pan}
              navigation={navigation}
              onZoom={setZoom}
              onSelection={onSelection}
              onPage={(n) => {
                setPage(n);
                setPageField(String(n));
                savePage(n);
              }}
              onLayout={(c, t) => {
                setColumns(c);
                setHasText(t);
              }}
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
          <div className="page-jump">
            <button
              aria-label="上一页"
              disabled={!doc || page <= 1}
              onClick={() => go(page - 1)}
            >
              <ChevronLeft />
            </button>
            <input
              aria-label="跳转页码"
              value={pageField}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setPageField(e.target.value)}
              inputMode="numeric"
              onBlur={() => {
                if (/^\d+$/.test(pageField.trim())) go(Number(pageField));
                else setPageField(String(page));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
            <span>/ {doc?.numPages || paper.pages}</span>
            <button
              aria-label="下一页"
              disabled={!doc || page >= doc.numPages}
              onClick={() => go(page + 1)}
            >
              <ChevronRight />
            </button>
          </div>
          <footer className="doc-foot">
            <span>
              <FileText />
              {page} / {doc?.numPages || paper.pages} 页
            </span>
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
                    路线图 #{String(roadmapContext.index + 1).padStart(2, "0")}/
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
            <span>
              {!hasText
                ? "本页没有可选择的文本"
                : smart
                  ? columns
                    ? "已识别双栏排版"
                    : "按版面顺序提取文本"
                  : "原始文本顺序"}
            </span>
          </footer>
        </section>
        {aside && (
          <aside
            style={
              panelWidth
                ? ({ "--panel-size": panelWidth + "px" } as React.CSSProperties)
                : undefined
            }
            className={"assistant-panel " + (mobilePanel ? "mobile-open" : "")}
          >
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label="调整阅读助手宽度"
              className="panel-grip"
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight")
                  setPanelWidth((w) =>
                    Math.min(
                      window.innerWidth * 0.55,
                      Math.max(
                        245,
                        (w || 300) + (e.key === "ArrowLeft" ? 20 : -20),
                      ),
                    ),
                  );
              }}
              onPointerDown={(e) =>
                e.currentTarget.setPointerCapture(e.pointerId)
              }
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  const panel =
                    e.currentTarget.parentElement!.getBoundingClientRect();
                  setPanelWidth(
                    Math.max(
                      245,
                      Math.min(
                        window.innerWidth * 0.55,
                        panel.right - e.clientX,
                      ),
                    ),
                  );
                }
              }}
            />
            <div className="panel-mobile-nav">
              <button
                className={tab === "translate" ? "active" : ""}
                onClick={() => setTab("translate")}
              >
                <Languages />
                划词翻译
              </button>
              <button
                className={tab === "ask" ? "active" : ""}
                onClick={() => setTab("ask")}
              >
                <MessagesSquare />
                智能问答
              </button>
              <button
                className={tab === "info" ? "active" : ""}
                onClick={() => setTab("info")}
              >
                <FileText /> 文献信息
              </button>
              <button
                aria-label="收起助手"
                onClick={() => setMobilePanel(false)}
              >
                <X />
              </button>
            </div>
            {tab === "translate" ? (
              <>
                <div className="translate-modes">
                  <button
                    className={academic ? "" : "current"}
                    onClick={() => setAcademic(false)}
                  >
                    <strong>通用翻译</strong>
                    <small>{engineName(source)}</small>
                  </button>
                  <button
                    className={academic ? "academic current" : "academic"}
                    onClick={() => setAcademic(true)}
                  >
                    <strong>学科翻译</strong>
                    <small>学术术语优先</small>
                  </button>
                </div>
                <div className="translation-options">
                  <label>
                    <input
                      type="checkbox"
                      checked={locked}
                      onChange={(e) => setLocked(e.target.checked)}
                    />
                    锁定
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={append}
                      onChange={(e) => setAppend(e.target.checked)}
                    />
                    连翻
                  </label>
                  <select
                    title="译文字号"
                    aria-label="译文字号"
                    value={fontSize}
                    onChange={(e) => setFontSize(Number(e.target.value))}
                  >
                    {[14, 16, 18, 20].map((n) => (
                      <option key={n} value={n}>
                        {n} 号
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="译文语言"
                    value={lang}
                    onChange={(e) => setLang(e.target.value)}
                  >
                    {["简体中文", "繁體中文", "English", "日本語"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </div>
                <div
                  ref={translationPanel}
                  className="translation-body native-translation split-translation"
                >
                  <section className="translation-section" aria-label="译文">
                    <div className="selection-label output-label">
                      <strong>译文</strong>
                      {transBusy && <LoaderCircle className="spin" />}
                      {picked && (
                        <>
                          <button
                            className="interpret"
                            onClick={() => {
                              setTab("ask");
                              setAttach(true);
                              setTimeout(
                                () =>
                                  document
                                    .querySelector<HTMLTextAreaElement>(
                                      ".composer textarea",
                                    )
                                    ?.focus(),
                                20,
                              );
                            }}
                          >
                            <MessagesSquare />
                            解读
                          </button>
                          <button
                            disabled={!translation}
                            aria-label="复制译文"
                            onClick={() => copy(translation)}
                          >
                            <Copy />
                            复制
                          </button>
                        </>
                      )}
                    </div>
                    <div
                      className="translation-scroll"
                      onPointerUp={readTranslationSelection}
                      onKeyUp={readTranslationSelection}
                    >
                      {picked ? (
                        <div
                          className="translated"
                          aria-live="polite"
                          style={{ fontSize }}
                        >
                          {translation ? (
                            <Markdown text={translation} pending={transBusy} />
                          ) : !transErr ? (
                            "正在翻译…"
                          ) : (
                            ""
                          )}
                        </div>
                      ) : (
                        <p className="await-selection">
                          在左侧论文中选中单词或段落，译文将显示在这里。
                        </p>
                      )}
                      {transErr && (
                        <div className="error">
                          {transErr}
                          <button onClick={() => setRetry((n) => n + 1)}>
                            重试
                          </button>
                        </div>
                      )}
                    </div>
                    {fragment.text &&
                      fragment.key === translationKey &&
                      !transBusy &&
                      !transErr && (
                        <button
                          className="align-selection"
                          onPointerDown={(e) => e.preventDefault()}
                          onClick={() =>
                            markApi.current?.align(
                              fragment.text,
                              translation,
                              picked,
                              anchors,
                              fragment.offset,
                            )
                          }
                        >
                          定位原文并批注
                        </button>
                      )}
                  </section>
                  <section className="original-section" aria-label="原文">
                    <div className="selection-label original-label">
                      <strong>原文</strong>
                      {picked && (
                        <>
                          <small>第 {selectionPage} 页</small>
                          <button
                            aria-label="复制原文"
                            onClick={() => copy(picked)}
                          >
                            <Copy />
                            复制
                          </button>
                        </>
                      )}
                    </div>
                    {picked && (
                      <div className="selection-actions">
                        <button
                          disabled={transBusy || !!transErr || !translation}
                          onClick={() =>
                            markApi.current?.note(
                              translation,
                              picked,
                              selectedParts,
                            )
                          }
                        >
                          译文批注
                        </button>
                        <button
                          onClick={() =>
                            markApi.current?.note("", picked, selectedParts)
                          }
                        >
                          写批注
                        </button>
                        <button
                          onClick={() => {
                            markApi.current?.startDrawing(picked);
                            setMobilePanel(false);
                          }}
                        >
                          手写
                        </button>
                        <button
                          onClick={() => {
                            setAttach(true);
                            setTab("ask");
                          }}
                        >
                          向助手提问
                        </button>
                      </div>
                    )}
                    <div className="original-scroll">
                      <OriginalExcerpt
                        runs={pickedRuns}
                        text={picked}
                        size={fontSize}
                      />
                    </div>
                  </section>
                </div>
              </>
            ) : tab === "info" ? (
              <div className="info-panel">
                <h2>文献信息</h2>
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
                  <dd>{paper.pages}</dd>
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
                page={attach ? selectionPage : page}
                ready={!!doc}
                quote={picked}
                parts={selectedParts}
                attach={attach}
                detach={() => setAttach(false)}
                go={go}
                note={(t, q, s) => markApi.current?.note(t, q, s)}
                refresh={() => markApi.current?.refresh()}
                notify={notify}
              />
            </div>
            <button className="panel-engine" onClick={settings}>
              <Zap />
              <span>
                {tab === "ask"
                  ? "DeepSeek Harness · Flash"
                  : engineName(source)}
              </span>
              <Settings2 />
            </button>
          </aside>
        )}
        <nav className="tool-rail" aria-label="阅读工具">
          {(
            [
              { id: "ask", name: "阅读助手", icon: <MessagesSquare /> },
              { id: "translate", name: "划词翻译", icon: <Languages /> },
              { id: "info", name: "文献信息", icon: <FileText /> },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              className={aside && tab === t.id ? "current" : ""}
              onClick={() => {
                setTab(t.id);
                showPanel();
              }}
            >
              {t.icon}
              <span>{t.name}</span>
            </button>
          ))}
        </nav>
      </div>
      <button className="mobile-assistant primary" onClick={showPanel}>
        <Languages />
        阅读助手
      </button>
    </div>
  );
}
