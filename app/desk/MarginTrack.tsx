import { Note, NoteStrip, type Links } from "./ReadingNotes";
import { useLayoutEffect, useRef, useState } from "react";
import { NotebookPen, PanelRightClose, X } from "lucide-react";
import { readLocal, saveLocal } from "./data";
import { firstPosition, arrangeNotes, type Mark } from "./marks";

export function MarginTrack({
  frame,
  hosts,
  notes,
  page: current,
  links,
  open,
  hide,
}: {
  frame: HTMLElement;
  hosts: HTMLElement[];
  notes: Mark[];
  page: number;
  links: Links;
  open: () => void;
  hide: () => void;
}) {
  const [folded, setFolded] = useState(() =>
    readLocal("reader.foldNotes", false),
  );
  function fold(next: boolean) {
    setFolded(next);
    try {
      saveLocal("reader.foldNotes", next);
    } catch {
      /* Session only */
    }
  }
  const host = frame.querySelector<HTMLElement>(".continuous")!;
  const track = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = track.current;
    if (!el || !host) return;
    const pages = hosts.map(
      (h) =>
        [
          h,
          el.querySelector<HTMLElement>(
            '[data-leaf="' + h.parentElement?.dataset.pageNumber + '"]',
          ),
        ] as const,
    );
    function position() {
      const top = el!.getBoundingClientRect().top;
      for (const [paper, leaf] of pages)
        if (leaf)
          leaf.style.transform =
            "translateY(" + (paper.getBoundingClientRect().top - top) + "px)";
    }
    function layout() {
      for (const [paper, leaf] of pages) {
        if (!leaf) continue;
        const height = paper.clientHeight;
        leaf.style.height = height + "px";
        const items = Array.from(
          leaf.querySelectorAll<HTMLElement>(".margin-entry"),
        );
        const tops = arrangeNotes(
          items.map((n) => Math.max(44, Number(n.dataset.y) * height)),
          items.map((n) => n.offsetHeight),
          height,
        );
        items.forEach((item, i) => {
          item.style.top = tops[i] + "px";
        });
      }
      position();
    }
    const observer = new ResizeObserver(layout);
    observer.observe(host);
    observer.observe(host.querySelector(".pdfViewer")!);
    for (const [paper, leaf] of pages)
      if (leaf) {
        observer.observe(paper);
        leaf
          .querySelectorAll(".margin-entry")
          .forEach((item) => observer.observe(item));
      }
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const leaf = (e.target as Element).closest<HTMLElement>(".margin-leaf");
      if (
        leaf &&
        (e.deltaY < 0
          ? leaf.scrollTop > 0
          : leaf.scrollTop + leaf.clientHeight < leaf.scrollHeight - 1)
      )
        return;
      e.preventDefault();
      host.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    };
    host.addEventListener("scroll", position, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });
    layout();
    return () => {
      observer.disconnect();
      host.removeEventListener("scroll", position);
      el.removeEventListener("wheel", wheel);
    };
  }, [host, hosts, notes, folded]);
  return (
    <aside
      className={"margin-track" + (folded ? " folded" : "")}
      aria-label="随文旁注"
    >
      <div className="margin-head">
        <button onClick={open} title="打开文档笔记">
          <NotebookPen size={14} /> 旁注 · {notes.length}
        </button>
        <div className="margin-head-actions">
          <button onClick={() => fold(true)} title="收起旁注，在底部逐条阅读">
            <PanelRightClose size={14} /> 收起
          </button>
          <button
            className="hide-margin"
            onClick={hide}
            title="隐藏旁注"
            aria-label="隐藏旁注"
          >
            <X size={14} />
          </button>
        </div>
      </div>
      <NoteStrip
        page={current}
        marks={notes}
        links={links}
        open={open}
        expand={() => fold(false)}
        hide={hide}
      />
      <div ref={track} className="margin-pages">
        {hosts.map((el) => {
          const page = Number(el.parentElement?.dataset.pageNumber);
          const list = notes.filter((m) => m.segments[0].page === page);
          if (!list.length) return null;
          return (
            <div className="margin-leaf" data-leaf={page} key={page}>
              {list.map((note) => (
                <div
                  key={note.id}
                  className="margin-entry"
                  data-y={firstPosition(note)}
                >
                  <Note
                    mark={note}
                    number={notes.indexOf(note) + 1}
                    links={links}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
