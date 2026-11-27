"use client";
import { useEffect, useRef, useState } from "react";
import {
  LibraryBig,
  Clock3,
  Star,
  Folder,
  Plus,
  Languages,
  MessagesSquare,
  Settings2,
  ChevronRight,
  ChevronLeft,
  Search,
  Menu,
  BookOpen,
  Ellipsis,
  ArrowUpDown,
  X,
  SlidersHorizontal,
  CircleUserRound,
  Check,
  FolderInput,
  Trash2,
  ExternalLink,
} from "lucide-react";
import {
  blank,
  samples,
  type Paper,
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
import { Modal, SourceDialog, ImportDialog } from "./Dialogs";
import Reader from "./Reader";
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

export default function Desk() {
  const [state, setState] = useState<State>(blank),
    [ready, setReady] = useState(false),
    [view, setView] = useState<View>("all"),
    [active, setActive] = useState(""),
    [initialTab, setInitialTab] = useState<"translate" | "ask">("translate"),
    [query, setQuery] = useState(""),
    [sort, setSort] = useState("default"),
    [grid, setGrid] = useState(false),
    [menu, setMenu] = useState(""),
    [dialog, setDialog] = useState(""),
    [field, setField] = useState(""),
    [target, setTarget] = useState<Paper | null>(null),
    [source, setSource] = useState<Source>(defaultSource),
    [mobileNav, setMobileNav] = useState(false),
    [toast, setToast] = useState(""),
    [folderError, setFolderError] = useState("");
  const [openIds, setOpenIds] = useState<string[]>([]),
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
  });
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const papers = [...state.added, ...samples]
    .filter((p) => !state.removed.includes(p.id))
    .map((p) => ({ ...p, folder: state.moved[p.id] ?? p.folder }));
  const paper = papers.find((p) => p.id === active);
  function notify(msg: string) {
    setToast(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 3200);
  }
  useEffect(() => {
    setState({ ...blank, ...readLocal("library", blank) });
    setOpenIds(readLocal("open-tabs", []));
    setTitles((t) => ({ ...t, ...readLocal("translated-titles", {}) }));
    setReady(true);
    fetch("/api/reader/source")
      .then((r) => r.json() as Promise<Source>)
      .then((v) => {
        if (v.kind) setSource(v);
      })
      .catch(() => {});
    function hash() {
      try {
        setActive(
          decodeURIComponent(location.hash.match(/^#read\/(.+)$/)?.[1] || ""),
        );
      } catch {
        setActive("");
      }
    }
    hash();
    window.addEventListener("hashchange", hash);
    return () => window.removeEventListener("hashchange", hash);
  }, []);
  useEffect(() => {
    if (ready)
      try {
        saveLocal("library", state);
      } catch {
        notify("浏览器存储已满，文献状态无法保存。");
      }
  }, [state, ready]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (location.hash) location.hash = "";
        setTimeout(() => search.current?.focus(), 50);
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
    if (active)
      setOpenIds((old) => (old.includes(active) ? old : [...old, active]));
  }, [active]);
  useEffect(() => {
    if (ready)
      try {
        saveLocal("open-tabs", openIds);
      } catch {}
  }, [ready, openIds]);
  useEffect(() => {
    setListPage(1);
    setSelected([]);
  }, [view, query, sort]);
  function open(p: Paper, tab: "translate" | "ask" = "translate") {
    setInitialTab(tab);
    setMenu("");
    setMobileNav(false);
    setActive(p.id);
    location.hash = "read/" + encodeURIComponent(p.id);
    setState((s) => ({
      ...s,
      visits: {
        ...s.visits,
        [p.id]: { page: s.visits[p.id]?.page || 1, time: Date.now() },
      },
    }));
  }
  function library(v: View) {
    setView(v);
    setQuery("");
    setActive("");
    if (location.hash) location.hash = "";
    setMenu("");
    setMobileNav(false);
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
        view === "folder:" + p.folder) &&
      [p.title, titles[p.id] || "", p.authors, p.venue, p.folder, p.year]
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
  function openTool(tab: "translate" | "ask") {
    const p = recent[0] || papers.find((x) => x.id === "bert") || papers[0];
    if (p) open(p, tab);
    else begin("import");
  }
  async function translateTitle(p: Paper) {
    setBusyTitle((v) => [...v, p.id]);
    try {
      const t = await streamAI(
        "translate",
        { text: p.title, language: "简体中文" },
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
  async function addFiles(files: File[], folder: string) {
    const items: Paper[] = [],
      failed: string[] = [];
    for (const f of files) {
      let d;
      try {
        d = await parsePdf(f);
        const metadata = await d.getMetadata().catch(() => null);
        const info = metadata?.info as
          | { Title?: string; Author?: string }
          | undefined;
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
        await fileSave(id, f);
        items.push(p);
      } catch {
        failed.push(f.name);
      } finally {
        await d?.destroy();
      }
    }
    if (items.length) {
      setState((s) => ({ ...s, added: [...items, ...s.added] }));
      setQuery("");
      setView(folder ? "folder:" + folder : "all");
      notify("已导入 " + items.length + " 篇文献");
    }
    return failed;
  }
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
              打开阅读
            </button>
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
          <h3>{p.title}</h3>
          <p>
            {authorLabel(p)}
            <span className="dot-sep">·</span>
            {state.visits[p.id]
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
      <header className="app-header">
        <button
          className="mobile-menu icon-btn"
          aria-label="打开导航"
          onClick={() => (paper ? library("all") : setMobileNav(true))}
        >
          <Menu />
        </button>
        <button className="wordmark" onClick={() => library("all")}>
          <img src="/favicon.svg" alt="" />
          <b>青鲸英文文献阅读器</b>
        </button>
        <div className="head-right">
          <button onClick={() => begin("source")}>
            <Settings2 />
            翻译源设置
          </button>
          <span className="head-divider" />
          <span className="local-account">
            <CircleUserRound />
            个人工作空间
          </span>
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
                  {state.folders.map((f) => (
                    <div key={f}>{navItem("folder:" + f, f, <Folder />)}</div>
                  ))}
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
              paper={paper}
              savedPage={state.visits[paper.id]?.page || 1}
              initialTab={initialTab}
              source={source}
              settings={() => begin("source")}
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
            />
          ) : (
            <div className="library-scroll">
              <div className="library-content">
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
                  </div>
                  <div className="library-filters">
                    <label className="search">
                      <Search />
                      <input
                        ref={search}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="搜索"
                        aria-label="搜索文献"
                      />
                      {query && (
                        <button
                          className="tiny-btn"
                          aria-label="清除搜索"
                          onClick={() => setQuery("")}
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
                      {state.folders.map((f) => (
                        <option key={f} value={"folder:" + f}>
                          {f}
                        </option>
                      ))}
                    </select>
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
                            recent: "最近阅读",
                          }).map(([v, t]) => (
                            <button
                              key={v}
                              onClick={() => {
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
                      value={grid ? "grid" : "table"}
                      onChange={(e) => setGrid(e.target.value === "grid")}
                    >
                      <option value="table">表格视图</option>
                      <option value="grid">书架视图</option>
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
                {filtered.length ? (
                  grid ? (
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
                            onClick={() =>
                              setSort(sort === "title" ? "default" : "title")
                            }
                          >
                            原文标题
                            <ArrowUpDown />
                          </button>
                          <span>译文标题</span>
                          <span>类目</span>
                          <span>文件夹</span>
                          <span>操作</span>
                        </div>
                        {pageRows.map((p) => (
                          <div
                            className={
                              "native-row paper-row " +
                              (selected.includes(p.id) ? "checked" : "")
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
                              title={p.title}
                            >
                              <PdfMark />
                              <span>{p.title}</span>
                            </button>
                            <span
                              className="translated-title"
                              title={titles[p.id] || ""}
                            >
                              {titles[p.id] || (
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
                              {p.venue === "arXiv"
                                ? "预印本"
                                : p.venue
                                  ? "会议论文"
                                  : "PDF 文献"}
                            </span>
                            <span className="table-folder" title={p.folder}>
                              {p.folder || "未分类"}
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
                          </div>
                        ))}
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
              </div>
            </div>
          )}
        </main>
      </div>
      {dialog === "source" && (
        <SourceDialog
          source={source}
          close={() => setDialog("")}
          onSave={(s) => {
            setSource(s);
            notify("翻译源已更新");
          }}
        />
      )}
      {dialog === "import" && (
        <ImportDialog
          folders={state.folders}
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
                if (!name || state.folders.includes(name)) {
                  setFolderError("请输入未使用的文件夹名称。");
                  return;
                }
                setState((s) => ({ ...s, folders: [...s.folders, name] }));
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
                  {state.folders.map((f) => (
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
