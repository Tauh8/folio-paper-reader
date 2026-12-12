"use client";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { Tag, PenLine, NotebookPen, FolderOpen, Trash2 } from "lucide-react";
import FileActions from "./FileActions";
import Popover from "./Popover";
import { Modal } from "./Dialogs";
import { action } from "./libraryApi";
import {
  matches,
  pageLabel,
  type LibraryInfo,
  type Mark,
  type Point,
  type Segment,
} from "./marks";
import type { Anchor, Rect } from "./selection";
import { highlightBox, highlightViewBox } from "./selectionGeometry";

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
  refresh: () => void;
};
type Props = {
  ink: boolean;
  onDraw: (ink: boolean) => void;
  pid: string;
  page: number;
  ready: boolean;
  api: Ref<MarkApi>;
  go: (p: number, fraction?: number) => void;
  showFolder: () => void;
  notify: (s: string) => void;
};
const palette = ["#f4d46a", "#a4d7c5", "#a9c7ee", "#eab4bb"];
const clamp = (v: number) => Math.max(0, Math.min(1, v));
function coordinates(el: Element, x: number, y: number): Point {
  const box = el.getBoundingClientRect();
  return [clamp((x - box.left) / box.width), clamp((y - box.top) / box.height)];
}
function rectStyle([l, t, r, b]: Rect) {
  return {
    left: l * 100 + "%",
    top: t * 100 + "%",
    width: (r - l) * 100 + "%",
    height: (b - t) * 100 + "%",
  };
}
function PageLayer({
  el,
  marks,
  ink,
  inkQuote,
  inspect,
  save,
  edit,
  color,
}: {
  el: HTMLElement;
  marks: Mark[];
  ink: boolean;
  inkQuote: string;
  inspect: (notes: Mark[]) => void;
  save: (m: Mark) => Promise<boolean>;
  edit: (m: Mark) => void;
  color: string;
}) {
  const page = Number(el.parentElement?.dataset.pageNumber);
  const [stroke, setStroke] = useState<Point[]>([]);
  const path = useRef<Point[] | null>(null);
  const drag = useRef<{
    start: Point;
    r: Rect;
    next: Rect;
    id: string;
    page: number;
  } | null>(null);
  const [moved, setMoved] = useState<{
    id: string;
    r: Rect;
    destination: HTMLElement;
  } | null>(null);
  const poly = (pts: Point[]) =>
    pts.map(([x, y]) => x * 1000 + "," + y * 1000).join(" ");
  const highlights = marks
    .filter((m) => m.kind === "highlight")
    .flatMap((mark) =>
      mark.segments
        .filter((s) => s.page === page)
        .map((segment) => ({ mark, segment })),
    );
  const pins = new Map<string, { at: Rect; notes: Mark[] }>();
  for (const { mark, segment } of highlights) {
    const r = segment.rects[0];
    if (!r || mark.id === "preview" || mark.margin?.page === page) continue;
    const key = r
      .slice(0, 2)
      .map((n) => n.toFixed(4))
      .join(",");
    const pin = pins.get(key);
    if (!pin) pins.set(key, { at: r, notes: [mark] });
    else if (!pin.notes.some((note) => note.id === mark.id))
      pin.notes.push(mark);
  }
  return (
    <div
      className={"paper-marks" + (ink ? " drawing" : "")}
      onPointerDown={(e) => {
        if (!ink || e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        path.current = [coordinates(el, e.clientX, e.clientY)];
        setStroke(path.current);
      }}
      onPointerMove={(e) => {
        if (path.current) {
          path.current.push(coordinates(el, e.clientX, e.clientY));
          setStroke([...path.current]);
        }
      }}
      onPointerUp={() => {
        const points = path.current;
        path.current = null;
        setStroke([]);
        if (points && points.length >= 2)
          void save({
            id: crypto.randomUUID(),
            kind: "ink",
            color,
            text: "手写批注",
            quote: inkQuote,
            revision: 0,
            segments: [{ page, rects: [], points }],
          });
      }}
      onPointerCancel={() => {
        path.current = null;
        setStroke([]);
      }}
    >
      {!!highlights.length && (
        <svg
          className="pdf-highlight-layer"
          aria-hidden="true"
          viewBox={highlightViewBox}
          preserveAspectRatio="none"
        >
          {highlights.map(({ mark, segment }, i) => (
            <g key={mark.id + i} fill={mark.color}>
              {segment.rects.map((bounds, j) => (
                <rect key={j} {...highlightBox(bounds)} />
              ))}
            </g>
          ))}
        </svg>
      )}
      {marks.map(
        (mark) =>
          mark.margin &&
          mark.margin.page === page && (
            <button
              key={mark.id}
              className="pdf-margin-note"
              aria-label={"查看批注：" + mark.text}
              onClick={() => inspect([mark])}
              style={{
                ...rectStyle(mark.margin.rect),
                fontSize: mark.margin.font * 100 + "cqw",
              }}
            >
              {mark.margin.lines.join("\n")}
            </button>
          ),
      )}
      {[...pins.entries()].map(([key, { at, notes }]) => (
        <button
          key={key}
          className="pdf-note-pin"
          title={notes.length > 1 ? notes.length + " 条批注" : notes[0].text}
          aria-label={
            notes.length > 1
              ? "查看此处的 " + notes.length + " 条批注"
              : "查看批注：" + notes[0].text.slice(0, 30)
          }
          onClick={() => inspect(notes)}
          style={{
            left: Math.max(0.014, at[0]) * 100 + "%",
            top: at[1] * 100 + "%",
            background: notes[0].color,
          }}
        >
          <NotebookPen size={10} />
        </button>
      ))}
      {marks
        .filter((m) => m.kind !== "highlight")
        .flatMap((m) =>
          m.segments
            .filter((s) => s.page === page)
            .map((s, i) => {
              if (m.kind === "ink")
                return (
                  <svg
                    key={m.id + i}
                    className="ink-layer"
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                  >
                    <polyline points={poly(s.points || [])} stroke={m.color} />
                    {!ink && (
                      <polyline
                        className="ink-hit"
                        points={poly(s.points || [])}
                        stroke="transparent"
                        role="button"
                        tabIndex={0}
                        aria-label="编辑手写批注"
                        onClick={() => edit(m)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            edit(m);
                          }
                        }}
                      />
                    )}
                  </svg>
                );
              const r = moved?.id === m.id ? moved.r : s.rects[0];
              return (
                <button
                  key={m.id}
                  className="pdf-mark-label"
                  style={{
                    ...rectStyle(r),
                    background: m.color,
                    opacity:
                      moved?.id === m.id && moved.destination !== el ? 0 : 1,
                  }}
                  title={m.text}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") edit(m);
                  }}
                  onPointerDown={(e) => {
                    if (ink) return;
                    e.stopPropagation();
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = {
                      start: coordinates(el, e.clientX, e.clientY),
                      id: m.id,
                      page,
                      r: s.rects[0],
                      next: s.rects[0],
                    };
                  }}
                  onPointerMove={(e) => {
                    const d = drag.current;
                    if (!d || d.id !== m.id) return;
                    const viewport = el.closest<HTMLElement>(".continuous");
                    if (viewport) {
                      const b = viewport.getBoundingClientRect();
                      if (e.clientY > b.bottom - 22) viewport.scrollTop += 16;
                      else if (e.clientY < b.top + 22) viewport.scrollTop -= 16;
                    }
                    const destination =
                      document
                        .elementFromPoint(e.clientX, e.clientY)
                        ?.closest(".page")
                        ?.querySelector<HTMLElement>(".pdf-mark-host") || el;
                    d.page = Number(
                      destination.parentElement?.dataset.pageNumber || page,
                    );
                    const [x, y] = coordinates(
                      destination,
                      e.clientX,
                      e.clientY,
                    );
                    const w = d.r[2] - d.r[0],
                      h = d.r[3] - d.r[1],
                      l = Math.max(0, Math.min(1 - w, d.r[0] + x - d.start[0])),
                      t = Math.max(0, Math.min(1 - h, d.r[1] + y - d.start[1]));
                    d.next = [l, t, l + w, t + h];
                    setMoved({ id: m.id, r: d.next, destination });
                  }}
                  onPointerCancel={() => {
                    drag.current = null;
                    setMoved(null);
                  }}
                  onPointerUp={async (e) => {
                    e.stopPropagation();
                    const d = drag.current;
                    drag.current = null;
                    if (
                      d &&
                      (d.page !== page ||
                        Math.abs(d.next[0] - d.r[0]) +
                          Math.abs(d.next[1] - d.r[1]) >
                          0.003)
                    )
                      await save({
                        ...m,
                        segments: [{ page: d.page, rects: [d.next] }],
                      });
                    else edit(m);
                    setMoved(null);
                  }}
                >
                  {m.text}
                </button>
              );
            }),
        )}
      {moved &&
        moved.destination !== el &&
        createPortal(
          <span
            className="pdf-mark-label label-ghost"
            style={{
              ...rectStyle(moved.r),
              background: marks.find((m) => m.id === moved.id)?.color,
            }}
          >
            {marks.find((m) => m.id === moved.id)?.text}
          </span>,
          moved.destination,
        )}
      {!!stroke.length && (
        <svg
          className="ink-layer"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
        >
          <polyline points={poly(stroke)} stroke={color} />
        </svg>
      )}
    </div>
  );
}
export default function PaperMarks({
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
  const [info, setInfo] = useState<LibraryInfo>({
    marks: [],
    desktop: null,
    source: false,
  });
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
  const latestRead = useRef(0);
  const changes = useRef<BroadcastChannel | null>(null);
  const refresh = useCallback(() => {
    const ticket = ++latestRead.current;
    return action<LibraryInfo>(pid, "/marks")
      .then((result) => {
        if (ticket === latestRead.current) setInfo(result);
      })
      .catch((e) => {
        if (ticket === latestRead.current) notify((e as Error).message);
      });
  }, [pid, notify]);
  useEffect(() => {
    if (!ready) return;
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("whale.marks." + pid);
    changes.current = channel;
    const sequence = latestRead;
    const sync = () => void refresh();
    channel?.addEventListener("message", sync);
    window.addEventListener("focus", sync);
    sync();
    return () => {
      window.removeEventListener("focus", sync);
      channel?.close();
      changes.current = null;
      sequence.current++;
    };
  }, [ready, pid, refresh]);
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
    try {
      const saved = await action<Mark>(pid, "/marks/" + m.id, "PUT", m);
      latestRead.current++;
      setInfo((old) => ({
        ...old,
        marks: [...old.marks.filter((x) => x.id !== m.id), saved],
      }));
      changes.current?.postMessage("updated");
      notify("批注已写入 PDF");
      return true;
    } catch (e) {
      if (dialog === "edit") setErr((e as Error).message);
      else notify((e as Error).message);
      await refresh();
      return false;
    }
  }
  async function remove(mark: Mark) {
    setSaving(true);
    setErr("");
    try {
      await action(
        pid,
        "/marks/" + mark.id + "?revision=" + mark.revision,
        "DELETE",
      );
      changes.current?.postMessage("updated");
      await refresh();
      if (dialog === "edit" || noteIds?.length === 1) close();
      else if (noteIds) setNoteIds(noteIds.filter((id) => id !== mark.id));
      notify("批注已从 PDF 删除");
    } catch (e) {
      setErr((e as Error).message);
      await refresh();
    } finally {
      setSaving(false);
      setRemoval(null);
    }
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
    refresh: () => {
      changes.current?.postMessage("updated");
      void refresh();
    },
    startDrawing: (quote) => {
      setInkQuote(quote);
      onDraw(true);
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
  return (
    <div className="paper-mark-tools" ref={toolbar}>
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
          className={"tool " + (ink ? "active" : "")}
          aria-label="手写批注"
          title="手写批注"
          aria-pressed={ink}
          disabled={!ready}
          onClick={() => {
            setInkQuote("");
            onDraw(!ink);
          }}
        >
          <PenLine />
          <span>手写批注</span>
        </button>
        <button
          className="tool"
          aria-label="文档批注"
          title="文档批注"
          onClick={() => {
            setNoteIds(null);
            void refresh();
            setDialog("list");
          }}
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
      {hosts.map((el) =>
        createPortal(
          <PageLayer
            el={el}
            marks={preview ? [...info.marks, preview] : info.marks}
            ink={ink}
            inkQuote={inkQuote}
            inspect={(notes) => {
              if (notes.length === 1) edit(notes[0]);
              else {
                setNoteIds(notes.map((n) => n.id));
                setDialog("list");
              }
            }}
            color={color === palette[0] ? "#238268" : color}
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
                <p>从网站库的 PDF 中删除这条批注？</p>
                <blockquote>{removal.text}</blockquote>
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
                <div className="mark-palette">
                  {palette.map((c) => (
                    <button
                      key={c}
                      title={c}
                      aria-label={"颜色 " + c}
                      aria-pressed={draft.color === c}
                      style={{ background: c }}
                      onClick={() => {
                        setColor(c);
                        setDraft({ ...draft, color: c });
                      }}
                    />
                  ))}
                </div>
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
                    disabled={saving || !draft.text.trim()}
                    onClick={async () => {
                      setSaving(true);
                      if (await save(draft)) close();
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
                {!info.marks.length && <p>这篇文献还没有批注。</p>}
                {info.marks
                  .filter((m) => !noteIds || noteIds.includes(m.id))
                  .map((m) => (
                    <div className="mark-row" key={m.id}>
                      <button
                        onClick={() => {
                          go(m.segments[0].page, m.segments[0].rects[0]?.[1]);
                          edit(m);
                        }}
                      >
                        <small>{pageLabel(m.segments)}</small> {m.text}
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
