"use client";
import {
  useEffectEvent,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import {
  Tag,
  PenLine,
  NotebookPen,
  FolderOpen,
  Trash2,
  Eraser,
  Undo2,
  Redo2,
  Eye,
  EyeOff,
  Check,
  LocateFixed,
  Search,
  Download,
} from "lucide-react";
import FileActions from "./FileActions";
import Popover from "./Popover";
import { Modal } from "./Dialogs";
import { useMarkStore } from "./useMarkStore";
import PageLayer, { type Drawing, type Brush } from "./PageLayer";
import { MarginTrack } from "./MarginTrack";
import { readLocal, saveLocal } from "./data";
import {
  matches,
  pageLabel,
  firstPosition,
  orderNotes,
  wantsMargin,
  isTextMark,
  markNames,
  type TextStyle,
  type Mark,
  type Segment,
} from "./marks";
import type { Anchor, Rect } from "./selection";

export type MarkApi = {
  startDrawing: (quote: string) => void;
  note: (initial: string, quote: string, segments: Segment[]) => void;
  align: (
    fragment: string,
    translation: string,
    original: string,
    anchors: Anchor[],
    offset: number,
  ) => void;
  refresh: (ids: string[]) => void;
  markup: (
    style: TextStyle,
    quote: string,
    parts: Segment[],
    color?: string,
  ) => void;
};
type Props = {
  noteHost: HTMLDivElement | null;
  ink: Drawing;
  onDraw: (ink: Drawing) => void;
  pid: string;
  page: number;
  ready: boolean;
  api: Ref<MarkApi>;
  go: (p: number, fraction?: number) => void;
  showFolder: () => void;
  notify: (s: string) => void;
};
export const palette = [
  "#f4d46a",
  "#a4d7c5",
  "#a9c7ee",
  "#eab4bb",
  "#c4b4ef",
  "#ffa672",
];
const pens = ["#238268", "#2858bb", "#d44842", "#8e53c6", "#d77c19", "#202932"];
const styles: TextStyle[] = ["highlight", "underline", "strike"];
const sizes = [0.9, 1.7, 3, 5];
const defaultBrush: Brush = {
  width: 1.7,
  color: pens[0],
  eraser: "partial",
  radius: 9,
};
function Colors({
  value,
  onChange,
  choices,
}: {
  value: string;
  onChange: (c: string) => void;
  choices: string[];
}) {
  return (
    <div className="mark-palette" role="group" aria-label="标记颜色">
      {choices.map((c) => (
        <button
          key={c}
          title={"颜色 " + c}
          aria-label={"颜色 " + c}
          aria-pressed={value === c}
          style={{ background: c }}
          onClick={() => onChange(c)}
        />
      ))}
      <input
        type="color"
        value={value}
        aria-label="自定义颜色"
        title="自定义颜色"
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
function PenSize({
  value,
  change,
}: {
  value: number;
  change: (n: number) => void;
}) {
  return (
    <div role="group" className="pen-sizes" aria-label="笔迹粗细">
      {sizes.map((w) => (
        <button
          key={w}
          title={w + " 磅"}
          aria-label={w + " 磅"}
          aria-pressed={w === value}
          onClick={() => change(w)}
        >
          <i style={{ height: w * 1.55 }} />
        </button>
      ))}
    </div>
  );
}

export default function PaperMarks({
  noteHost,
  ink,
  onDraw,
  pid,
  page,
  ready,
  api,
  go,
  showFolder,
  notify,
}: Props) {
  const { info, pending, writing, can, commit, refresh, assistantUpdate } =
    useMarkStore(pid, ready, notify);
  const [brush, setBrush] = useState(() =>
    readLocal<Brush>("reader.brush", defaultBrush),
  );
  const [hidden, hide] = useState(false);
  const [search, setSearch] = useState("");
  const [range, setRange] = useState("all");
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [filter, setFilter] = useState("");
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  function changeBrush(update: Partial<Brush>) {
    const value = { ...brush, ...update };
    setBrush(value);
    try {
      saveLocal("reader.brush", value);
    } catch {
      /* Session only */
    }
  }
  function draw(mode: Drawing) {
    if (mode) {
      hide(false);
      window.getSelection()?.removeAllRanges();
    }
    onDraw(mode);
  }
  const [removal, setRemoval] = useState<Mark | null>(null);
  const [noteIds, setNoteIds] = useState<string[] | null>(null);
  const [hosts, setHosts] = useState<HTMLElement[]>([]);
  const [dialog, setDialog] = useState<
    "edit" | "list" | "files" | "align" | null
  >(null);
  const [draft, setDraft] = useState<Mark | null>(null),
    [inkQuote, setInkQuote] = useState(""),
    [color, setColor] = useState(palette[0]);
  const [saving, setSaving] = useState(false),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  const [options, setOptions] = useState<ReturnType<typeof matches>>([]),
    [selected, setSelected] = useState(0),
    [fragment, setFragment] = useState("");
  const lookup = useRef<AbortController | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const key = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      dialog ||
      document.querySelector("dialog[open]") ||
      (e.target instanceof Element &&
        e.target.closest("input,textarea,select,[contenteditable=true]"))
    )
      return;
    const k = e.key.toLowerCase();
    if (k === "escape" && ink) {
      e.preventDefault();
      draw(false);
      return;
    }
    if (!(e.metaKey || e.ctrlKey) || e.altKey || !(k === "z" || k === "y"))
      return;
    const direction = k === "y" || e.shiftKey ? "redo" : "undo";
    if (!can[direction] && !writing) return;
    e.preventDefault();
    void commit(direction);
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => key(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  useEffect(() => () => lookup.current?.abort(), []);
  useEffect(() => {
    if (!ready) return;
    const viewer = toolbar.current
      ?.closest(".document")
      ?.querySelector(".pdfViewer");
    if (!viewer) return;
    let frame = 0;
    const scan = () => {
      frame = 0;
      setFrame(viewer.closest<HTMLElement>(".pdf-frame"));
      const items = Array.from(
        viewer.querySelectorAll<HTMLElement>(".page[data-loaded]"),
      ).map((page) => {
        let el = page.querySelector<HTMLElement>(":scope > .pdf-mark-host");
        if (!el) {
          el = document.createElement("div");
          el.className = "pdf-mark-host";
          page.appendChild(el);
        }
        return el;
      });
      setHosts((old) =>
        old.length === items.length && old.every((x, i) => x === items[i])
          ? old
          : items,
      );
    };
    const observer = new MutationObserver((events) => {
      if (
        !frame &&
        events.some(
          (e) =>
            !(e.target as Element).closest(".pdf-mark-host, .selection-bands"),
        )
      )
        frame = requestAnimationFrame(scan);
    });
    observer.observe(viewer, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-loaded"],
    });
    scan();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ready, pid]);
  function close() {
    lookup.current?.abort();
    setRemoval(null);
    setConfirmBulk(false);
    setRange("all");
    setDialog(null);
    setErr("");
  }
  function labelBox(): Rect {
    const host = hosts.find(
      (el) => Number(el.parentElement?.dataset.pageNumber) === page,
    );
    const view = host?.closest(".continuous")?.getBoundingClientRect();
    if (!host || !view) return [0.14, 0.2, 0.36, 0.235];
    const paper = host.getBoundingClientRect();
    const top = Math.max(
      0,
      Math.min(
        0.94,
        (Math.max(view.top, paper.top) +
          Math.min(view.bottom, paper.bottom) -
          2 * paper.top) /
          (2 * paper.height) -
          0.02,
      ),
    );
    return [0.14, top, 0.36, top + 0.035];
  }
  function edit(m: Mark) {
    setErr("");
    setDraft(m);
    setDialog("edit");
  }
  function note(initial: string, quote: string, parts: Segment[]) {
    if (!parts.length) {
      notify("请先选择原文");
      return;
    }
    edit({
      id: crypto.randomUUID(),
      kind: "highlight",
      text: initial,
      quote,
      color,
      segments: parts,
      revision: 0,
    });
  }
  async function save(m: Mark) {
    const before = m.revision
      ? info.marks.find((x) => x.id === m.id)
      : undefined;
    if (m.revision && before?.revision !== m.revision) {
      setErr("批注已被更新或删除，请重新选择");
      return false;
    }
    hide(false);
    const ok = await commit(
      [{ before, after: m }],
      dialog === "edit" ? setErr : undefined,
    );
    if (ok && dialog === "edit") notify("批注已写入 PDF");
    return ok;
  }
  async function remove(mark: Mark) {
    setSaving(true);
    setErr("");
    if (await commit([{ before: mark }], setErr)) {
      if (dialog === "edit" || noteIds?.length === 1) close();
      else if (noteIds) setNoteIds(noteIds.filter((id) => id !== mark.id));
      notify("已删除批注，可撤销");
    }
    setSaving(false);
    setRemoval(null);
  }
  async function align(
    highlight: string,
    translation: string,
    original: string,
    anchors: Anchor[],
    offset: number,
  ) {
    lookup.current?.abort();
    const ctrl = new AbortController();
    lookup.current = ctrl;
    setOptions([]);
    setSelected(0);
    setFragment(highlight);
    setBusy(true);
    setErr("");
    setDialog("align");
    try {
      const response = await fetch("/api/reader/locate", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: original,
          translation,
          highlight,
          offset,
        }),
      });
      const result = (await response.json()) as {
        quotes: string[];
        error?: string;
      };
      if (!response.ok) throw Error(result.error || "定位失败");
      const candidates = (result.quotes as string[]).flatMap((q) =>
        matches(anchors, q),
      );
      if (!candidates.length)
        throw Error(
          "未找到可验证的对应原文。请缩短译文选段或直接在原文上批注。",
        );
      setOptions(candidates);
    } catch (e) {
      if (!ctrl.signal.aborted) setErr((e as Error).message);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  useImperativeHandle(api, () => ({
    note,
    align,
    refresh: assistantUpdate,
    markup: (kind, quote, parts, tint) => {
      if (!parts.length) return;
      if (tint) setColor(tint);
      void save({
        id: crypto.randomUUID(),
        kind,
        text: "",
        quote,
        segments: parts,
        revision: 0,
        color:
          tint ??
          (kind === "highlight"
            ? color
            : kind === "strike"
              ? pens[2]
              : pens[0]),
      });
    },
    startDrawing: (quote) => {
      setInkQuote(quote);
      draw("pen");
    },
  }));
  const preview =
    dialog === "align" && options[selected]
      ? {
          id: "preview",
          kind: "highlight" as const,
          text: "",
          quote: "",
          color: "#70b4f1",
          segments: options[selected].segments,
          revision: 0,
        }
      : null;
  const ordered = [...info.marks].sort(
    (a, b) =>
      a.segments[0].page - b.segments[0].page ||
      firstPosition(a) - firstPosition(b),
  );
  const notes = hidden
    ? []
    : orderNotes(ordered.filter((m) => wantsMargin(m) && !m.margin));
  const listed = ordered.filter(
    (m) =>
      (!noteIds || noteIds.includes(m.id)) &&
      (!filter || m.kind === filter) &&
      (range === "all" ||
        (range === "page"
          ? m.segments.some((s) => s.page === page)
          : !!m.text.trim())) &&
      (m.text + " " + m.quote)
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  function exportNotes() {
    const text = listed
      .map((m) =>
        [
          "## " + pageLabel(m.segments) + " · " + markNames[m.kind],
          m.quote && "> " + m.quote.replaceAll("\n", "\n> "),
          m.text,
        ]
          .filter(Boolean)
          .join("\n\n"),
      )
      .join("\n\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([text], { type: "text/markdown;charset=utf-8" }),
    );
    link.download = "Folio-" + pid + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  }
  function openList() {
    setSearch("");
    setFilter("");
    setNoteIds(null);
    void refresh();
    setDialog("list");
  }
  const historyButtons = (["undo", "redo"] as const).map((dir) => {
    const label = dir === "undo" ? "撤销" : "重做";
    return (
      <button
        className="tool"
        key={dir}
        data-history={dir}
        aria-label={label}
        title={label + (dir === "undo" ? " (⌘/Ctrl Z)" : " (⌘/Ctrl Shift Z)")}
        disabled={!can[dir] && !writing}
        onClick={() => void commit(dir)}
      >
        {dir === "undo" ? <Undo2 /> : <Redo2 />}
        <span>{label}</span>
      </button>
    );
  });
  return (
    <div className="paper-mark-tools" ref={toolbar} aria-busy={writing > 0}>
      <Popover
        inline
        label="批注与文件"
        className="mark-actions"
        triggerClass={ink ? "tool active" : "tool"}
        trigger={<NotebookPen />}
      >
        <button
          className="tool"
          aria-label="创建标签"
          title="创建标签"
          disabled={!ready}
          onClick={() =>
            edit({
              id: crypto.randomUUID(),
              kind: "label",
              text: "",
              quote: "",
              color,
              segments: [{ page, rects: [labelBox()] }],
              revision: 0,
            })
          }
        >
          <Tag />
          <span>创建标签</span>
        </button>
        <button
          className={"tool " + (ink === "pen" ? "active" : "")}
          aria-label="手写批注"
          title="手写批注"
          aria-pressed={ink === "pen"}
          disabled={!ready}
          onClick={() => {
            setInkQuote("");
            draw(ink === "pen" ? false : "pen");
          }}
        >
          <PenLine />
          <span>手写批注</span>
        </button>
        <button
          className={"tool " + (ink === "eraser" ? "active" : "")}
          aria-label="橡皮擦"
          title="橡皮擦"
          aria-pressed={ink === "eraser"}
          disabled={!ready}
          onClick={() => draw(ink === "eraser" ? false : "eraser")}
        >
          <Eraser />
          <span>橡皮擦</span>
        </button>
        {historyButtons}
        <button
          className="tool"
          aria-label="文档批注"
          title="文档批注"
          onClick={openList}
        >
          <NotebookPen />
          <span>文档批注</span>
        </button>
        <button
          className="tool"
          aria-label="文件位置"
          title="文件位置"
          onClick={() => {
            setErr("");
            setDialog("files");
          }}
        >
          <FolderOpen />
          <span>文件位置</span>
        </button>
      </Popover>
      {noteHost &&
        createPortal(
          <>
            <div className="notes-title">
              <strong>文档批注 · {ordered.length}</strong>
              <button onClick={openList}>管理与导出</button>
            </div>
            {!ordered.length && (
              <p>选中文字后添加高亮、划线或笔记，就能在这里回看。</p>
            )}
            {ordered.map((m) => (
              <article key={m.id}>
                <button
                  onClick={() => go(m.segments[0].page, firstPosition(m))}
                  title="定位原文"
                >
                  {pageLabel(m.segments)} · {markNames[m.kind]}
                </button>
                <button
                  onClick={() => edit(m)}
                  title="编辑批注"
                  style={{ borderColor: m.color }}
                >
                  {m.quote && <span>{m.quote}</span>}
                  {m.text || (!m.quote && markNames[m.kind])}
                </button>
              </article>
            ))}
          </>,
          noteHost,
        )}
      {frame &&
        notes.length > 0 &&
        createPortal(
          <MarginTrack
            frame={frame}
            hosts={hosts}
            notes={notes}
            edit={edit}
            go={go}
          />,
          frame,
        )}
      {ink &&
        frame &&
        createPortal(
          <div className="brush-bar" role="group" aria-label="绘制选项">
            <button
              title="手写笔，按住 Shift 画直线"
              aria-label="手写笔"
              aria-pressed={ink === "pen"}
              onClick={() => draw("pen")}
            >
              <PenLine />
            </button>
            <button
              title="擦除"
              aria-label="擦除"
              aria-pressed={ink === "eraser"}
              onClick={() => draw("eraser")}
            >
              <Eraser />
            </button>
            <i />
            {ink === "pen" ? (
              <>
                <Colors
                  choices={pens}
                  value={brush.color}
                  onChange={(color) => changeBrush({ color })}
                />
                <i />
                <PenSize
                  value={brush.width}
                  change={(width) => changeBrush({ width })}
                />
              </>
            ) : (
              <>
                <select
                  aria-label="擦除方式"
                  value={brush.eraser}
                  onChange={(e) =>
                    changeBrush({ eraser: e.target.value as Brush["eraser"] })
                  }
                >
                  <option value="partial">局部擦 · 手写</option>
                  <option value="stroke">整笔擦 · 手写</option>
                  <option value="mark">整条擦 · 所有标记</option>
                </select>
                <input
                  type="range"
                  aria-label="橡皮大小"
                  min={4}
                  max={28}
                  step={1}
                  value={brush.radius}
                  onChange={(e) =>
                    changeBrush({ radius: Number(e.target.value) })
                  }
                />
              </>
            )}
            <i />
            <button
              title="完成绘制 (Esc)"
              aria-label="完成绘制"
              className="done"
              onClick={() => draw(false)}
            >
              <Check />
            </button>
          </div>,
          frame,
        )}
      {hosts.map((el) =>
        createPortal(
          <PageLayer
            el={el}
            marks={[
              ...(hidden ? [] : info.marks),
              ...pending,
              ...(preview ? [preview] : []),
            ]}
            notes={notes}
            brush={brush}
            erase={(edits) => void commit(edits)}
            ink={ink}
            inkQuote={inkQuote}
            inspect={(notes) => {
              if (notes.length === 1) edit(notes[0]);
              else {
                setSearch("");
                setFilter("");
                setNoteIds(notes.map((n) => n.id));
                setDialog("list");
              }
            }}
            save={save}
            edit={edit}
          />,
          el,
          el.parentElement?.dataset.pageNumber,
        ),
      )}
      {dialog && (
        <Modal
          title={
            removal
              ? "删除批注"
              : {
                  edit:
                    draft?.kind === "label"
                      ? "标签"
                      : draft?.kind === "ink"
                        ? "手写批注"
                        : "选段批注",
                  list: "文档批注",
                  files: "文件位置",
                  align: "定位对应原文",
                }[dialog]
          }
          onClose={() => {
            if (!saving) {
              if (removal) setRemoval(null);
              else close();
            }
          }}
        >
          <div className="mark-dialog">
            {removal && (
              <>
                <p>从 PDF 删除这条标记？删除后可以撤销。</p>
                <blockquote>{removal.text || removal.quote}</blockquote>
                <div className="dialog-actions">
                  <button
                    className="quiet-btn"
                    disabled={saving}
                    onClick={() => setRemoval(null)}
                  >
                    取消
                  </button>
                  <button
                    className="remove-btn"
                    disabled={saving}
                    onClick={() => void remove(removal)}
                  >
                    确认删除
                  </button>
                </div>
              </>
            )}
            {!removal && dialog === "edit" && draft && (
              <>
                {draft.quote && <blockquote>{draft.quote}</blockquote>}
                <label>
                  {draft.kind === "label" ? "标签文字" : "批注内容"}
                  <textarea
                    autoFocus
                    value={draft.text}
                    maxLength={draft.kind === "label" ? 100 : 24000}
                    onChange={(e) =>
                      setDraft({ ...draft, text: e.target.value })
                    }
                  />
                </label>
                {isTextMark(draft) && (
                  <div className="mark-edit-style">
                    {styles.map((kind) => (
                      <button
                        key={kind}
                        aria-pressed={draft.kind === kind}
                        onClick={() => setDraft({ ...draft, kind })}
                      >
                        {markNames[kind]}
                      </button>
                    ))}
                    {draft.text.trim() && (
                      <label>
                        <input
                          type="checkbox"
                          checked={
                            draft.placement
                              ? draft.placement === "margin"
                              : wantsMargin(draft) || draft.revision === 0
                          }
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              placement: e.target.checked ? "margin" : "pin",
                            })
                          }
                        />
                        页边显示
                      </label>
                    )}
                  </div>
                )}
                <Colors
                  value={draft.color}
                  choices={
                    draft.kind === "highlight" || draft.kind === "label"
                      ? palette
                      : pens
                  }
                  onChange={(c) => {
                    if (draft.kind === "highlight") setColor(c);
                    setDraft({ ...draft, color: c });
                  }}
                />
                {draft.kind === "ink" && (
                  <PenSize
                    value={draft.width ?? 1.7}
                    change={(width) => setDraft({ ...draft, width })}
                  />
                )}
                <div className="dialog-actions">
                  {draft.revision > 0 && (
                    <button
                      className="quiet-btn delete-mark"
                      disabled={saving}
                      onClick={() => setRemoval(draft)}
                    >
                      <Trash2 size={15} /> 删除批注
                    </button>
                  )}
                  <button
                    className="primary"
                    disabled={
                      saving || (draft.kind === "label" && !draft.text.trim())
                    }
                    onClick={async () => {
                      setSaving(true);
                      if (
                        await save(
                          isTextMark(draft) &&
                            draft.text.trim() &&
                            !draft.placement &&
                            (wantsMargin(draft) || draft.revision === 0)
                            ? { ...draft, placement: "margin" }
                            : draft,
                        )
                      )
                        close();
                      setSaving(false);
                    }}
                  >
                    保存到 PDF
                  </button>
                </div>
                {err &&
                  info.marks.some(
                    (m) => m.id === draft.id && m.revision > draft.revision,
                  ) && (
                    <button
                      className="quiet-btn"
                      onClick={() => {
                        const latest = info.marks.find(
                          (m) => m.id === draft.id,
                        );
                        if (latest) edit(latest);
                      }}
                    >
                      载入最新批注
                    </button>
                  )}
              </>
            )}
            {!removal && dialog === "list" && (
              <>
                <div className="mark-filter">
                  <label>
                    <Search size={15} />
                    <input
                      type="search"
                      placeholder="搜索批注或原文"
                      aria-label="搜索批注或原文"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setConfirmBulk(false);
                      }}
                    />
                  </label>
                  <select
                    aria-label="筛选标记"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setConfirmBulk(false);
                    }}
                  >
                    <option value="">全部类型</option>
                    {Object.entries(markNames).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="mark-bulk">
                  <select
                    aria-label="批注范围"
                    value={range}
                    onChange={(e) => {
                      setRange(e.target.value);
                      setConfirmBulk(false);
                    }}
                  >
                    <option value="all">所有页</option>
                    <option value="page">当前页</option>
                    <option value="notes">含笔记</option>
                  </select>
                  <button
                    disabled={
                      writing > 0 || !listed.length || listed.length > 512
                    }
                    title="每批最多 512 条，可通过撤销恢复"
                    onClick={async () => {
                      if (!confirmBulk) {
                        setConfirmBulk(true);
                        return;
                      }
                      if (
                        await commit(
                          listed.map((before) => ({ before })),
                          setErr,
                        )
                      ) {
                        setConfirmBulk(false);
                        notify("已批量移除标记，可撤销");
                      }
                    }}
                  >
                    {confirmBulk
                      ? "确认移除 " + listed.length + " 条"
                      : "移除筛选结果"}
                  </button>
                  {confirmBulk && (
                    <button onClick={() => setConfirmBulk(false)}>取消</button>
                  )}
                </div>
                <div className="mark-summary">
                  <span>{listed.length} 条</span>
                  <button
                    onClick={() => {
                      hide(!hidden);
                      onDraw(false);
                      close();
                    }}
                  >
                    {hidden ? <Eye /> : <EyeOff />}
                    {hidden ? "显示标记" : "隐藏标记"}
                  </button>
                  <button disabled={!listed.length} onClick={exportNotes}>
                    <Download />
                    导出笔记
                  </button>
                </div>
                {!listed.length && (
                  <p>
                    {info.marks.length
                      ? "没有匹配的标记"
                      : "选中文字或用手写笔添加第一条标记。"}
                  </p>
                )}
                {listed.map((m) => (
                  <div className="mark-row" key={m.id}>
                    <button onClick={() => edit(m)} title="编辑标记">
                      <small>
                        <i style={{ background: m.color }} />
                        {pageLabel(m.segments)} · {markNames[m.kind]}
                      </small>{" "}
                      {m.text || m.quote}
                    </button>
                    <button
                      aria-label="定位原文"
                      title="定位原文"
                      onClick={() => {
                        hide(false);
                        go(m.segments[0].page, firstPosition(m));
                        close();
                      }}
                    >
                      <LocateFixed size={15} />
                    </button>
                    <button
                      aria-label="删除批注"
                      title="删除批注"
                      onClick={() => setRemoval(m)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </>
            )}
            {dialog === "align" && (
              <>
                <blockquote>{fragment}</blockquote>
                {busy && <p>正在定位英文原句…</p>}
                {options.map((o, i) => (
                  <label key={i}>
                    <input
                      type="radio"
                      checked={i === selected}
                      onChange={() => {
                        setSelected(i);
                        go(o.segments[0].page, o.segments[0].rects[0]?.[1]);
                      }}
                    />{" "}
                    {pageLabel(o.segments)} · {o.quote}
                  </label>
                ))}
                {options.length > 0 && (
                  <button
                    className="primary"
                    onClick={() =>
                      note(
                        fragment,
                        options[selected].quote,
                        options[selected].segments,
                      )
                    }
                  >
                    在此处批注
                  </button>
                )}
              </>
            )}
            {dialog === "files" && (
              <div className="paper-file-actions">
                <FileActions
                  pid={pid}
                  known={info}
                  showFolder={showFolder}
                  close={close}
                  notify={notify}
                />
              </div>
            )}
            {err && <p className="error">{err}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}
