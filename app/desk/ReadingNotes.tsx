import { useState, type CSSProperties } from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  NotebookPen,
  PanelRightOpen,
  Pencil,
  Search,
  X,
} from "lucide-react";
import { markNames, pageLabel, wantsMargin, type Mark } from "./marks";

export type Links = {
  active: string;
  point: (id: string) => void;
  locate: (m: Mark) => void;
  edit: (m: Mark) => void;
};
export function Note({
  mark: m,
  number,
  links,
  full = false,
}: {
  mark: Mark;
  number?: number;
  links: Links;
  full?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasBody = !!m.text.trim(),
    quoted = !!m.quote && hasBody && m.quote !== m.text;
  const kind = markNames[m.kind];
  return (
    <article
      className={"reading-note" + (links.active === m.id ? " linked" : "")}
      style={{ "--mark": m.color } as CSSProperties}
      onMouseEnter={() => links.point(m.id)}
      onMouseLeave={() => links.point("")}
      onFocus={() => links.point(m.id)}
      onBlur={() => links.point("")}
    >
      <div className="note-origin">
        <button title="定位原文" onClick={() => links.locate(m)}>
          {number ? <b>{number}</b> : <i />}
          {pageLabel(m.segments)}
          {!wantsMargin(m) && <span>{kind}</span>}
          <ArrowUpRight size={13} />
        </button>
        <button
          title="编辑批注"
          aria-label="编辑批注"
          onClick={() => links.edit(m)}
        >
          <Pencil size={13} />
        </button>
      </div>
      <div className="note-copy">{m.text || m.quote || kind}</div>
      {quoted && (
        <button
          className={"note-quotation" + (expanded ? " expanded" : "")}
          title={full ? "展开或收起原文" : "定位原文"}
          aria-expanded={full ? expanded : undefined}
          onClick={() => (full ? setExpanded(!expanded) : links.locate(m))}
        >
          {m.quote}
        </button>
      )}
    </article>
  );
}

export function ReadingNotes({
  marks,
  notes,
  page,
  links,
  manage,
  marginHidden,
  onToggleMargin,
}: {
  marks: Mark[];
  page: number;
  links: Links;
  notes: Mark[];
  manage: () => void;
  marginHidden?: boolean;
  onToggleMargin?: () => void;
}) {
  const [query, search] = useState(""),
    [scope, filter] = useState("全部");
  const numbers = new Map(notes.map((m, i) => [m.id, i + 1]));
  const rows = marks.filter(
    (m) =>
      (scope === "全部" ||
        (scope === "本页"
          ? m.segments.some((s) => s.page === page)
          : !!m.text.trim())) &&
      [m.quote, m.text, markNames[m.kind]]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <header className="notes-head">
        <div>
          <strong>
            文档批注 <span>{rows.length}</span>
          </strong>
          <div className="notes-head-actions">
            {onToggleMargin && notes.length > 0 && (
              <button
                onClick={onToggleMargin}
                title={marginHidden ? "在阅读区显示旁注" : "隐藏阅读区旁注条"}
              >
                {marginHidden ? "显示旁注" : "隐藏旁注"}
              </button>
            )}
            <button onClick={manage}>管理与导出</button>
          </div>
        </div>
        {!!marks.length && (
          <>
            <label>
              <Search size={15} />
              <input
                type="search"
                aria-label="搜索笔记和原文"
                placeholder="搜索笔记和原文"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {query && (
                <button
                  title="清空搜索"
                  aria-label="清空搜索"
                  onClick={() => search("")}
                >
                  <X size={14} />
                </button>
              )}
            </label>
            <nav>
              {["全部", "本页", "有笔记"].map((t) => (
                <button
                  key={t}
                  aria-pressed={scope === t}
                  onClick={() => filter(t)}
                >
                  {t === "本页" ? "第 " + page + " 页" : t}
                </button>
              ))}
            </nav>
          </>
        )}
      </header>
      <div
        className="notes-flow"
        key={scope + query + (scope === "本页" ? page : "")}
      >
        {rows.map((m) => (
          <Note
            key={m.id}
            mark={m}
            number={numbers.get(m.id)}
            links={links}
            full
          />
        ))}
        {!rows.length && (
          <div className="notes-empty">
            <NotebookPen size={26} />
            <strong>{!marks.length ? "还没有批注" : "没有匹配的批注"}</strong>
            {!marks.length ? (
              "选中一段原文，写下笔记或标出重点。"
            ) : (
              <button
                onClick={() => {
                  search("");
                  filter("全部");
                }}
              >
                查看全部
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

// Compact windows reserve a single row outside the canvas, even as PDF.js recycles pages.
export function NoteStrip({
  marks,
  page,
  links,
  open,
  expand,
  hide,
}: {
  marks: Mark[];
  page: number;
  links: Links;
  open: () => void;
  expand: () => void;
  hide: () => void;
}) {
  const [picked, pick] = useState("");
  let index = marks.findIndex(
    (m) => m.id === picked && m.segments[0].page === page,
  );
  if (index < 0) index = marks.findIndex((m) => m.segments[0].page >= page);
  if (index < 0) index = marks.length - 1;
  const m = marks[index];
  const step = (next: Mark) => {
    pick(next.id);
    links.locate(next);
  };
  return (
    <div className="note-strip" style={{ "--mark": m.color } as CSSProperties}>
      <button
        className="strip-index"
        onClick={open}
        title="打开文档笔记"
        aria-label={`打开文档笔记，第 ${index + 1} 条，共 ${marks.length} 条`}
      >
        <NotebookPen size={15} /> {index + 1} / {marks.length}
      </button>
      <button
        className="strip-body"
        onClick={() => step(m)}
        title={m.text}
        onMouseEnter={() => links.point(m.id)}
        onMouseLeave={() => links.point("")}
      >
        <b>第 {m.segments[0].page} 页</b>
        {m.text}
      </button>
      <button
        title="上一条笔记"
        aria-label="上一条笔记"
        disabled={!index}
        onClick={() => step(marks[index - 1])}
      >
        <ChevronLeft size={16} />
      </button>
      <button
        title="下一条笔记"
        aria-label="下一条笔记"
        disabled={index === marks.length - 1}
        onClick={() => step(marks[index + 1])}
      >
        <ChevronRight size={16} />
      </button>
      <button className="expand-margin" onClick={expand} title="随原文显示旁注">
        <PanelRightOpen size={15} /> 展开旁注
      </button>
      <button
        className="hide-margin"
        onClick={hide}
        title="隐藏旁注条"
        aria-label="隐藏旁注条"
      >
        <X size={15} />
      </button>
    </div>
  );
}
