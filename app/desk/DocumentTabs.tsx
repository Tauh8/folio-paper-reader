import { useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, LibraryBig, X } from "lucide-react";
import type { Paper } from "./data";
import Popover from "./Popover";

type Props = {
  papers: Paper[];
  active: string;
  home: () => void;
  open: (paper: Paper) => void;
  close: (paper: Paper, next?: Paper) => void;
};

export default function DocumentTabs({
  papers,
  active,
  home,
  open,
  close,
}: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(1);
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    // Reserve the overflow control before choosing a whole number of
    // tabs. A clipped close button must never look like a separate action.
    const adjust = () => {
      const width = el.clientWidth;
      const available = width - (papers.length * 150 > width ? 36 : 0);
      setCapacity(Math.max(1, Math.floor(available / 150)));
    };
    adjust();
    const observer = new ResizeObserver(adjust);
    observer.observe(el);
    return () => observer.disconnect();
  }, [papers.length]);
  if (!papers.length) return null;
  const cursor = Math.max(
    0,
    papers.findIndex((p) => p.id === active),
  );
  const first = Math.min(
    Math.max(0, papers.length - capacity),
    Math.floor(cursor / capacity) * capacity,
  );
  const shown = papers.slice(first, first + capacity);
  return (
    <nav className="document-tabs" aria-label="已打开的文献">
      <button
        className={"home-tab" + (!active ? " current" : "")}
        aria-current={!active ? "page" : undefined}
        title="返回文献库"
        aria-label="文献库"
        onClick={home}
      >
        <LibraryBig />
        <span>文献库</span>
      </button>
      <div className="tab-window" ref={strip}>
        <div className="tab-strip">
          {shown.map((p, i) => (
            <div
              className={"doc-tab" + (active === p.id ? " current" : "")}
              key={p.id}
            >
              <button
                title={p.title}
                aria-current={active === p.id ? "page" : undefined}
                onClick={() => open(p)}
              >
                {p.title}
              </button>
              <button
                className="tab-close"
                aria-label={"关闭标签：" + p.title}
                title="关闭标签"
                onClick={() =>
                  close(p, papers[first + i + 1] ?? papers[first + i - 1])
                }
              >
                <X />
              </button>
            </div>
          ))}
        </div>
        {papers.length > capacity && (
          <Popover
            className="tabs-menu"
            label="所有标签页"
            trigger={<ChevronDown />}
          >
            {papers.map((p) => (
              <button
                key={p.id}
                title={p.title}
                onClick={() => open(p)}
                aria-current={active === p.id ? "page" : undefined}
              >
                <span>{p.title}</span>
                {active === p.id && <Check />}
              </button>
            ))}
          </Popover>
        )}
      </div>
    </nav>
  );
}
