import { openReaderWindow } from "../../lib/desktop-bridge";
import {
  AppWindowMac,
  BookOpen,
  Check,
  ChevronDown,
  LibraryBig,
  X,
} from "lucide-react";
import type { Paper } from "./data";
import Popover from "./Popover";

type Props = {
  papers: Paper[];
  recent?: Paper;
  active: string;
  home: () => void;
  open: (paper: Paper) => void;
  close: (paper: Paper, next?: Paper) => void;
};

export default function DocumentTabs({
  papers,
  recent,
  active,
  home,
  open,
  close,
}: Props) {
  const resume = recent ?? papers.at(-1);
  if (!resume) return null;
  const current = papers.find((p) => p.id === active);
  return (
    <nav className="document-tabs" aria-label="已打开的文献">
      {current ? (
        <button
          className="home-tab"
          title="返回文献库"
          aria-label="文献库"
          onClick={home}
        >
          <LibraryBig />
          <span>文献库</span>
        </button>
      ) : (
        <button
          className="home-tab"
          title={resume.title}
          aria-label="返回阅读"
          onClick={() => open(resume)}
        >
          <BookOpen />
          <span>返回阅读</span>
        </button>
      )}
      <Popover
        className="paper-switcher"
        label="所有标签页"
        triggerClass="paper-current"
        trigger={
          <>
            <span>{current?.title ?? "已打开的文献 · " + papers.length}</span>
            <ChevronDown />
          </>
        }
      >
        {papers.map((p, i) => (
          <div key={p.id} className="paper-choice">
            <button
              aria-current={p.id === active ? "page" : undefined}
              title={p.title}
              onClick={() => open(p)}
            >
              {p.id === active && <Check />}
              <span>{p.title}</span>
            </button>
            <button
              className="tab-close"
              title="在新窗口中打开"
              aria-label={"在新窗口中打开：" + p.title}
              onClick={() => openReaderWindow(p.id)}
            >
              <AppWindowMac />
            </button>
            <button
              className="tab-close"
              aria-label={"关闭标签：" + p.title}
              title="关闭标签"
              data-keep-open="true"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                if (e.detail === 0) {
                  const row = e.currentTarget.closest(".paper-choice");
                  const sibling = (row?.nextElementSibling ??
                    row?.previousElementSibling) as HTMLElement | null;
                  const nextFocus =
                    sibling?.querySelector<HTMLElement>(
                      'button[data-keep-open="true"]',
                    ) ?? sibling?.querySelector<HTMLElement>("button");
                  if (nextFocus) {
                    requestAnimationFrame(() =>
                      nextFocus.focus({ preventScroll: true }),
                    );
                  }
                }
                close(p, papers[i + 1] ?? papers[i - 1]);
              }}
            >
              <X />
            </button>
          </div>
        ))}
      </Popover>
    </nav>
  );
}
