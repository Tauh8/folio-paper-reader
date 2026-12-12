import { useLayoutEffect, useRef } from "react";
import { firstPosition, arrangeNotes, type Mark } from "./marks";

export function MarginTrack({
  frame,
  hosts,
  notes,
  edit,
  go,
}: {
  frame: HTMLElement;
  hosts: HTMLElement[];
  notes: Mark[];
  edit: (mark: Mark) => void;
  go: (page: number, fraction: number) => void;
}) {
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
      const top = host.getBoundingClientRect().top;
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
          items.map((n) => Number(n.dataset.y) * height),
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
  }, [host, hosts, notes]);
  return (
    <aside className="margin-track" aria-label="页边笔记" ref={track}>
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
                <button
                  className="margin-index"
                  aria-label={
                    "定位第 " + page + " 页笔记 " + (notes.indexOf(note) + 1)
                  }
                  title="回到原段落"
                  onClick={() => go(page, firstPosition(note))}
                >
                  {notes.indexOf(note) + 1}
                </button>
                <button
                  className="margin-body"
                  title="编辑页边笔记"
                  onClick={() => edit(note)}
                >
                  {note.text}
                </button>
              </div>
            ))}
          </div>
        );
      })}
    </aside>
  );
}
