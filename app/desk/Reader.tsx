"use client";
import { useEffect, useRef, useState } from "react";
import {
  CircleMinus,
  CirclePlus,
  Hand,
  TextCursor,
  ArrowLeft,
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
  Send,
  Zap,
  LoaderCircle,
  X,
  RefreshCw,
  Quote,
  ExternalLink,
  Square,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import {
  type Paper,
  type Source,
  engineName,
  openPdf,
  pageText,
  readLocal,
  saveLocal,
  streamAI,
} from "./data";
import PdfPage from "./PdfPage";
type Msg = { role: "user" | "assistant"; content: string };
type Props = {
  paper: Paper;
  savedPage: number;
  initialTab: "translate" | "ask";
  source: Source;
  settings: () => void;
  starred: boolean;
  toggleStar: () => void;
  savePage: (n: number) => void;
  notify: (s: string) => void;
};
export default function Reader({
  paper,
  savedPage,
  initialTab,
  source,
  settings,
  starred,
  toggleStar,
  savePage,
  notify,
}: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [page, setPage] = useState(savedPage),
    [pageField, setPageField] = useState(String(savedPage)),
    [reload, setReload] = useState(0),
    [loadError, setLoadError] = useState("");
  const [zoom, setZoom] = useState(1),
    [fit, setFit] = useState(670),
    [smart, setSmart] = useState(true),
    [outline, setOutline] = useState(false),
    [aside, setAside] = useState(true),
    [mobilePanel, setMobilePanel] = useState(initialTab === "ask"),
    [tab, setTab] = useState<"translate" | "ask" | "info">(initialTab),
    [columns, setColumns] = useState(false),
    [hasText, setHasText] = useState(true);
  const [picked, setPicked] = useState(""),
    [translation, setTranslation] = useState(""),
    [lang, setLang] = useState("简体中文"),
    [transBusy, setTransBusy] = useState(false),
    [transErr, setTransErr] = useState(""),
    [retry, setRetry] = useState(0);
  const [chat, setChat] = useState<Msg[]>([]),
    [draft, setDraft] = useState(""),
    [answer, setAnswer] = useState(""),
    [asking, setAsking] = useState(false),
    [askErr, setAskErr] = useState(""),
    [attach, setAttach] = useState(false);
  const canvasArea = useRef<HTMLDivElement>(null),
    chatEnd = useRef<HTMLDivElement>(null),
    askBox = useRef<HTMLTextAreaElement>(null),
    askAbort = useRef<AbortController | null>(null),
    cache = useRef(new Map<string, string>()),
    texts = useRef(new Map<number, string>()),
    live = useRef(true),
    selectionPage = useRef(page);
  const [locked, setLocked] = useState(false),
    [append, setAppend] = useState(false),
    [academic, setAcademic] = useState(false),
    [fontSize, setFontSize] = useState(14),
    [panelWidth, setPanelWidth] = useState(0),
    [pan, setPan] = useState(false);
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const lastPicked = useRef<{ s: string; t: number }>({ s: "", t: 0 });
  const copy = (s: string) =>
    navigator.clipboard
      .writeText(s)
      .then(() => notify("已复制"))
      .catch(() => notify("请选中文字后复制。"));
  const sourceId = source.kind + "|" + source.base + "|" + source.model;
  useEffect(() => {
    live.current = true;
    setChat(readLocal<Msg[]>("chat." + paper.id, []));
    return () => {
      live.current = false;
      askAbort.current?.abort();
    };
  }, [paper.id]);
  useEffect(() => {
    const ctrl = new AbortController();
    let loaded: PDFDocumentProxy | undefined;
    setLoadError("");
    setDoc(null);
    openPdf(paper, ctrl.signal)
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
  }, [paper.id, reload]);
  useEffect(() => {
    const el = canvasArea.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setFit(
        Math.max(
          220,
          Math.min(
            1800,
            Math.floor(
              e.contentRect.width - (e.contentRect.width < 650 ? 12 : 20),
            ),
          ),
        ),
      ),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    setPageField(String(page));
    canvasArea.current?.scrollTo(0, 0);
  }, [page]);
  useEffect(() => {
    if (tab !== "translate" || !picked) return;
    const ctrl = new AbortController();
    const key = [sourceId, lang, academic, picked].join("\u0000");
    setTransErr("");
    const hit = cache.current.get(key);
    if (hit) {
      setTranslation(hit);
      setTransBusy(false);
      return;
    }
    setTranslation("");
    setTransBusy(true);
    const t = setTimeout(() => {
      streamAI(
        "translate",
        { text: picked, language: lang, academic },
        ctrl.signal,
        (s) => {
          if (!ctrl.signal.aborted) setTranslation(s);
        },
      )
        .then((s) => {
          if (cache.current.size > 90) cache.current.clear();
          cache.current.set(key, s);
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) setTransErr(e.message);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setTransBusy(false);
        });
    }, 100);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [picked, sourceId, lang, academic, retry, tab]);
  useEffect(() => {
    if (tab === "ask" && (asking || chat.length))
      chatEnd.current?.scrollIntoView({ block: "nearest" });
  }, [tab, answer, chat, asking]);
  function go(n: number) {
    if (!doc) return;
    const next = Math.max(1, Math.min(doc.numPages, Math.round(n) || 1));
    setPage(next);
    setPageField(String(next));
    savePage(next);
    setMobilePanel(false);
  }
  function onSelection(s: string) {
    if (pan || (locked && tab === "translate")) return;
    const now = Date.now();
    if (lastPicked.current.s === s && now - lastPicked.current.t < 480) return;
    lastPicked.current = { s, t: now };
    const next = append && picked && tab === "translate" ? picked + " " + s : s;
    if (next.length > 16000) {
      notify("选段过长，请分段选择。");
      return;
    }
    selectionPage.current = page;
    setPicked(next);
    if (tab === "info") setTab("translate");
    setAside(true);
    setMobilePanel(true);
    if (tab === "ask") setAttach(true);
  }
  async function context(question: string, signal: AbortSignal) {
    if (!doc) throw Error("请等待文献加载完成。");
    const all: { n: number; s: string; rank: number }[] = [];
    const terms = question.toLowerCase().match(/[\p{L}\d-]{2,}/gu) || [];
    for (let n = 1; n <= doc.numPages; n++) {
      if (signal.aborted) throw new DOMException("已停止", "AbortError");
      let s = texts.current.get(n);
      if (s === undefined) {
        s = await pageText(doc, n);
        texts.current.set(n, s);
      }
      if (s)
        all.push({
          n,
          s,
          rank:
            terms.reduce(
              (k, w) => k + (s.toLowerCase().includes(w) ? 4 : 0),
              0,
            ) +
            (n === page ? 15 : 0) +
            (n <= 2 ? 8 : 0) +
            (n > doc.numPages * 0.83 ? 2 : 0),
        });
    }
    if (!all.length)
      throw Error("这份 PDF 没有可提取的文字，请导入带文本层的版本。");
    let total = 0;
    const part = all
      .sort((a, b) => b.rank - a.rank)
      .filter((p) => {
        if (total + p.s.length > 307000) return false;
        total += p.s.length;
        return true;
      })
      .sort((a, b) => a.n - b.n);
    return (
      paper.title +
      "\n" +
      part.map((x) => "[第 " + x.n + " 页]\n" + x.s).join("\n\n")
    );
  }
  async function ask(s: string) {
    const q = s.trim();
    if (!q || asking || !doc) return;
    setAskErr("");
    setAsking(true);
    setAnswer("");
    setDraft("");
    const ctrl = new AbortController();
    askAbort.current = ctrl;
    const sc =
      attach && picked
        ? "\n\n选段 [第 " +
          selectionPage.current +
          " 页]：" +
          picked.slice(0, 1600)
        : "";
    const next: Msg[] = [...chat, { role: "user", content: q + sc }];
    setChat(next);
    setAttach(false);
    try {
      const ctx = await context(q, ctrl.signal);
      const out = await streamAI(
        "ask",
        { text: q + sc, context: ctx, history: chat.slice(-8) },
        ctrl.signal,
        (s) => {
          if (live.current) setAnswer(s);
        },
      );
      if (live.current) {
        const done: Msg[] = [...next, { role: "assistant", content: out }];
        setChat(done);
        try {
          saveLocal("chat." + paper.id, done.slice(-32));
        } catch {
          notify("当前对话未能保存到浏览器。");
        }
      }
    } catch (e) {
      if (live.current) {
        setAskErr(ctrl.signal.aborted ? "回答已停止。" : (e as Error).message);
        setDraft(q);
        setAttach(!!sc);
        setChat(chat);
      }
    } finally {
      if (live.current) {
        setAsking(false);
        setAnswer("");
      }
    }
  }
  function content(s: string) {
    return s.split(/(\[第\s*\d+\s*页\])/g).map((part, i) => {
      const m = part.match(/^\[第\s*(\d+)\s*页\]$/);
      return m ? (
        <button key={i} className="citation" onClick={() => go(Number(m[1]))}>
          {part}
        </button>
      ) : (
        part
      );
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
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}% <ChevronDown />
            </button>
            <button
              className="icon-btn zoom-control"
              aria-label="缩小"
              disabled={zoom <= 0.65}
              onClick={() =>
                setZoom((z) => Math.max(0.65, +(z - 0.15).toFixed(2)))
              }
            >
              <CircleMinus />
            </button>
            <button
              className="icon-btn zoom-control"
              aria-label="放大"
              disabled={zoom >= 2}
              onClick={() =>
                setZoom((z) => Math.min(2, +(z + 0.15).toFixed(2)))
              }
            >
              <CirclePlus />
            </button>
            <i />
            <button
              className={"tool " + (pan ? "active" : "")}
              aria-label="拖动页面"
              title="拖动页面"
              onClick={() => setPan(true)}
            >
              <Hand />
            </button>
            <button
              className={"tool " + (!pan ? "active" : "")}
              aria-label="选择文本"
              title="选择文本"
              onClick={() => setPan(false)}
            >
              <TextCursor />
            </button>
            <button
              className="tool"
              aria-label="全屏阅读"
              title="全屏阅读"
              onClick={() => {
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
              className="icon-btn"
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
          <div
            className={"canvas-area " + (pan ? "pan" : "")}
            ref={canvasArea}
            onPointerDown={(e) => {
              if (!pan) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                x: e.clientX,
                y: e.clientY,
                left: e.currentTarget.scrollLeft,
                top: e.currentTarget.scrollTop,
              };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (pan && d)
                e.currentTarget.scrollTo(
                  d.left + d.x - e.clientX,
                  d.top + d.y - e.clientY,
                );
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
          >
            {doc ? (
              <PdfPage
                doc={doc}
                page={page}
                width={Math.round(fit * zoom)}
                smart={smart}
                onSelection={onSelection}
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
                      onClick={() => setReload((n) => n + 1)}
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
          </div>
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
              onBlur={() => go(Number(pageField))}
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
                <div className="translation-body native-translation">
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
                            setTimeout(() => askBox.current?.focus(), 20);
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
                  {picked ? (
                    <div
                      className="translated"
                      aria-live="polite"
                      style={{ fontSize }}
                    >
                      {translation || (!transErr ? "正在翻译…" : "")}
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
                  <div className="selection-label original-label">
                    <strong>原文</strong>
                    {picked && (
                      <>
                        <small>第 {selectionPage.current} 页</small>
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
                  <blockquote>{picked || "等待选择原文…"}</blockquote>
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
            ) : (
              <>
                <div className="chat-log">
                  {!chat.length && !asking && (
                    <div className="ask-intro">
                      <span className="assistant-icon">
                        <MessagesSquare />
                      </span>
                      <h3>向这篇论文提问</h3>
                      <p>回答会引用文中的相关页码。</p>
                      {[
                        "这篇论文的核心贡献是什么？",
                        "请解释本文的研究方法。",
                        "实验结果支持哪些结论？",
                      ].map((q) => (
                        <button key={q} disabled={!doc} onClick={() => ask(q)}>
                          {q}
                          <ChevronRight />
                        </button>
                      ))}
                    </div>
                  )}
                  {chat.map((m, i) => (
                    <div key={i} className={"message " + m.role}>
                      <small>{m.role === "user" ? "你" : "阅读助手"}</small>
                      <div>{content(m.content)}</div>
                    </div>
                  ))}
                  {asking && (
                    <div className="message assistant">
                      <small>阅读助手</small>
                      <div>
                        {answer ? (
                          content(answer)
                        ) : (
                          <>
                            <LoaderCircle className="spin" /> 正在查阅论文…
                          </>
                        )}
                      </div>
                    </div>
                  )}
                  {askErr && <p className="error">{askErr}</p>}
                  <div ref={chatEnd} />
                </div>
                <div className="composer">
                  {attach && picked && (
                    <div className="attached">
                      <Quote />
                      <span>{picked}</span>
                      <button
                        aria-label="移除选段"
                        onClick={() => setAttach(false)}
                      >
                        <X />
                      </button>
                    </div>
                  )}
                  <textarea
                    ref={askBox}
                    aria-label="输入论文问题"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    maxLength={680}
                    placeholder="就这篇论文提问…"
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        ask(draft);
                      }
                    }}
                  />
                  <div>
                    <small>Enter 发送</small>
                    {asking ? (
                      <button
                        className="send"
                        aria-label="停止生成"
                        onClick={() => askAbort.current?.abort()}
                      >
                        <Square />
                      </button>
                    ) : (
                      <button
                        className="send"
                        disabled={!draft.trim() || !doc}
                        aria-label="发送问题"
                        onClick={() => ask(draft)}
                      >
                        <Send />
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
            <button className="panel-engine" onClick={settings}>
              <Zap />
              <span>{engineName(source)}</span>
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
