import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NotebookPen } from "lucide-react";
import {
  replaceMarks,
  isTextMark,
  wantsMargin,
  type Gesture,
  type Point,
  type Mark,
} from "./marks";
import { eraserGesture, type EraserMode } from "./eraser";
import type { Rect } from "./selection";
import { highlightBox, highlightViewBox } from "./selectionGeometry";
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
export type Drawing = "pen" | "eraser" | false;
export type Brush = {
  color: string;
  width: number;
  eraser: EraserMode;
  radius: number;
};
export default function PageLayer({
  el,
  marks: source,
  ink,
  inkQuote,
  inspect,
  save,
  edit,
  brush,
  erase,
  notes,
}: {
  el: HTMLElement;
  marks: Mark[];
  ink: Drawing;
  inkQuote: string;
  inspect: (notes: Mark[]) => void;
  save: (m: Mark) => Promise<boolean>;
  edit: (m: Mark) => void;
  brush: Brush;
  erase: (edits: Gesture) => void;
  notes: Mark[];
}) {
  const { color, width } = brush;
  const [preview, setPreview] = useState<Gesture>([]);
  const marks = preview.length ? replaceMarks(source, preview) : source;
  const erasing = useRef<ReturnType<typeof eraserGesture> | null>(null);
  const pointer = useRef<number | null>(null);
  const cursor = useRef<HTMLSpanElement>(null);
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
    .filter(isTextMark)
    .flatMap((mark) =>
      mark.segments
        .filter((s) => s.page === page)
        .map((segment) => ({ mark, segment })),
    );
  const pins = new Map<string, { at: Rect; notes: Mark[] }>();
  for (const { mark, segment } of highlights) {
    const r = segment.rects[0];
    if (!r || !mark.text.trim() || mark.id === "preview" || wantsMargin(mark))
      continue;
    const key = r
      .slice(0, 2)
      .map((n) => n.toFixed(4))
      .join(",");
    const pin = pins.get(key);
    if (!pin) pins.set(key, { at: r, notes: [mark] });
    else if (!pin.notes.some((note) => note.id === mark.id))
      pin.notes.push(mark);
  }
  // Text must stay selectable through saved highlights. Only open the
  // editor on a stationary click, never on a drag or a double click.
  const hit = useEffectEvent((x: number, y: number) => {
    if (
      ink ||
      !el.isConnected ||
      document.querySelector("dialog[open]") ||
      !window.getSelection()?.isCollapsed
    )
      return;
    const [u, v] = coordinates(el, x, y);
    const found = highlights.filter(
      ({ mark, segment }) =>
        mark.id !== "preview" &&
        segment.rects.some(
          ([l, t, r, b]) => u >= l && u <= r && v >= t && v <= b,
        ),
    );
    if (found.length) inspect(Array.from(new Set(found.map((h) => h.mark))));
  });
  useEffect(() => {
    // PDF.js may recycle the page between a render and this effect.
    const paper = el.parentElement;
    if (!paper) return;
    let timer = 0;
    const click = (e: MouseEvent) => {
      clearTimeout(timer);
      if (
        e.detail !== 1 ||
        (e.target as Element).closest("button,.paper-marks") ||
        paper.closest(".pan")
      )
        return;
      timer = window.setTimeout(() => hit(e.clientX, e.clientY), 260);
    };
    paper.addEventListener("click", click);
    return () => {
      clearTimeout(timer);
      paper.removeEventListener("click", click);
    };
  }, [el]);
  function cancel() {
    erasing.current = null;
    pointer.current = null;
    path.current = null;
    setStroke([]);
    setPreview([]);
  }
  function aim(x: number, y: number) {
    const pt = coordinates(el, x, y);
    if (cursor.current) {
      cursor.current.style.left = pt[0] * 100 + "%";
      cursor.current.style.top = pt[1] * 100 + "%";
    }
    return pt;
  }
  const lineStyle = (size: number) => ({
    strokeWidth: "calc(" + size + "px * var(--total-scale-factor, 1))",
  });
  return (
    <div
      className={"paper-marks" + (ink ? " drawing " + ink : "")}
      onPointerDown={(e) => {
        if (!ink || pointer.current !== null || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        el.closest<HTMLElement>(".continuous")?.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        pointer.current = e.pointerId;
        const pt = aim(e.clientX, e.clientY);
        if (ink === "eraser") {
          erasing.current = eraserGesture(
            source,
            page,
            el.getBoundingClientRect(),
            brush.radius,
            brush.eraser,
          );
          setPreview(erasing.current(pt));
        } else {
          path.current = [pt];
          setStroke([pt]);
        }
      }}
      onPointerMove={(e) => {
        if (!ink) return;
        const pt = aim(e.clientX, e.clientY);
        if (pointer.current !== e.pointerId) return;
        if (erasing.current) setPreview(erasing.current(pt));
        else if (path.current) {
          const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
          for (const event of events)
            path.current.push(coordinates(el, event.clientX, event.clientY));
          if (!events.length) path.current.push(pt);
          setStroke(e.shiftKey ? [path.current[0], pt] : [...path.current]);
        }
      }}
      onPointerUp={(e) => {
        if (pointer.current !== e.pointerId) return;
        const pt = aim(e.clientX, e.clientY);
        if (ink === "eraser" && erasing.current) {
          const edits = erasing.current(pt);
          if (edits.length) erase(edits);
        } else if (ink === "pen" && path.current) {
          const points = e.shiftKey
            ? [path.current[0], pt]
            : [...path.current, pt];
          void save({
            id: crypto.randomUUID(),
            kind: "ink",
            color,
            width,
            text: "手写批注",
            quote: inkQuote,
            revision: 0,
            segments: [{ page, rects: [], points }],
          });
        }
        cancel();
      }}
      onPointerCancel={(e) => {
        if (pointer.current === e.pointerId) cancel();
      }}
      onLostPointerCapture={(e) => {
        if (pointer.current === e.pointerId) cancel();
      }}
    >
      {ink === "eraser" && (
        <span
          className="eraser-ring"
          ref={cursor}
          style={{ width: brush.radius * 2, height: brush.radius * 2 }}
        />
      )}
      {!!highlights.length && (
        <svg
          className="pdf-highlight-layer"
          aria-hidden="true"
          viewBox={highlightViewBox}
          preserveAspectRatio="none"
        >
          {highlights.map(({ mark, segment }, i) => (
            <g
              key={mark.id + i}
              fill={mark.color}
              opacity={mark.kind === "highlight" ? 0.36 : 1}
            >
              {segment.rects.map((bounds, j) =>
                mark.kind === "highlight" ? (
                  <rect key={j} {...highlightBox(bounds)} />
                ) : (
                  <line
                    key={j}
                    x1={bounds[0] * 10000}
                    x2={bounds[2] * 10000}
                    y1={
                      (bounds[1] +
                        (bounds[3] - bounds[1]) *
                          (mark.kind === "strike" ? 0.52 : 0.94)) *
                      10000
                    }
                    y2={
                      (bounds[1] +
                        (bounds[3] - bounds[1]) *
                          (mark.kind === "strike" ? 0.52 : 0.94)) *
                      10000
                    }
                    vectorEffect="non-scaling-stroke"
                    stroke={mark.color}
                    style={lineStyle(0.9)}
                  />
                ),
              )}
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
      {notes.map((note, i) => {
        if (note.segments[0].page !== page) return null;
        const r = note.segments[0].rects[0];
        return (
          <span
            className="paragraph-index"
            aria-hidden="true"
            key={note.id}
            style={{
              left: Math.max(0.021, r[0]) * 100 + "%",
              top: r[1] * 100 + "%",
            }}
          >
            {i + 1}
          </span>
        );
      })}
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
        .filter((m) => !isTextMark(m))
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
                    <polyline
                      points={poly(s.points || [])}
                      stroke={m.color}
                      style={lineStyle(m.width ?? 1.7)}
                    />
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
          <polyline
            points={poly(stroke)}
            stroke={color}
            style={lineStyle(width)}
          />
        </svg>
      )}
    </div>
  );
}
