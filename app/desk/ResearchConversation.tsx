"use client";
import {
  useDeferredValue,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowDown,
  Copy,
  FilePlus2,
  Files,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import FolioSpark from "./FolioSpark";
import Markdown from "./Markdown";
import type { Evidence, Task } from "./researchChat";
import type { LiveReply } from "./useResearch";

function Streaming({ live, count }: { live: LiveReply; count: number }) {
  const text = useDeferredValue(
    useSyncExternalStore(live.subscribe, live.snapshot),
  );
  const stage = useSyncExternalStore(live.subscribe, live.phase);
  return text ? (
    <Markdown text={text} pending />
  ) : (
    <div role="status" className="research-thinking">
      <LoaderCircle className="spin" />
      {stage || (count ? "正在阅读 " + count + " 篇文献…" : "正在思考…")}
    </div>
  );
}

type Props = {
  turns: Task[];
  live: (id: string) => LiveReply | undefined;
  title: (id: string) => string;
  evidence: (rows: Evidence[]) => ReactNode;
  go: (id: string, page: number) => void;
  note: (turn: Task) => void;
  copy: (text: string) => void;
  retry?: (turn: Task) => void;
};

export default function ResearchConversation({
  turns,
  live,
  title,
  evidence,
  go,
  note,
  copy,
  retry,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const last = turns.at(-1);
  function bottom() {
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
    pinned.current = true;
  }
  useLayoutEffect(() => {
    bottom();
  }, [last?.id]);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const observer = new ResizeObserver((entries) => {
      // Expanding a source list should keep its heading in view.
      if (
        pinned.current &&
        (last?.status === "running" ||
          entries.some((entry) => entry.target === el))
      )
        el.scrollTop = el.scrollHeight;
      setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= 50);
    });
    observer.observe(el);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, [last?.status]);
  return (
    <div className="research-conversation">
      <div
        className="research-scroll"
        ref={viewport}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 50;
          setAway(!pinned.current);
        }}
      >
        <div
          ref={content}
          className="research-turns"
          role="log"
          aria-label="当前对话"
          aria-live="polite"
        >
          {turns.map((t) => {
            const { result } = t;
            const text = result?.answer || t.partial;
            const waiting = t.status === "running";
            const stream = waiting ? live(t.id) : undefined;
            return (
              <article key={t.id} className="research-turn">
                <div className="research-question" aria-label="你">
                  {t.ids.length > 0 && (
                    <div
                      className="research-docs"
                      title={
                        t.ids.length > 6
                          ? undefined
                          : t.ids.map(title).join("\n")
                      }
                    >
                      <Files />
                      <span>
                        {t.ids.length === 1
                          ? title(t.ids[0])
                          : (t.kind === "compare" ? "对比 " : "已附 ") +
                            t.ids.length +
                            " 篇文献"}
                      </span>
                    </div>
                  )}
                  {t.question}
                </div>
                <div
                  className="research-answer"
                  aria-label="Folio"
                  aria-busy={waiting}
                >
                  <div className="research-author">
                    <FolioSpark />
                    Folio
                  </div>
                  {stream ? (
                    <Streaming live={stream} count={t.ids.length} />
                  ) : text ? (
                    <Markdown text={text} />
                  ) : null}
                  {t.status === "stopped" && (
                    <p className="research-muted">已停止生成</p>
                  )}
                  {t.error && <p role="alert">{t.error}</p>}
                  {result?.context && (
                    <details className="research-evidence scope-report">
                      <summary>
                        检索 {result.context.scanned} 篇 · 发给模型{" "}
                        {result.context.sources.length} 篇相关内容
                      </summary>
                      <p className="research-muted">
                        本机检索 {result.context.pages.toLocaleString()}{" "}
                        页，发送标题、页码与{" "}
                        {result.context.characters.toLocaleString()} 字正文
                        {result.context.unavailable > 0
                          ? "，另有 " +
                            result.context.unavailable +
                            " 篇没有可读正文"
                          : ""}
                        。点击页码可回看。
                      </p>
                      {result.context.sources.map((s) => (
                        <div key={s.id}>
                          <span>
                            [{s.doc}] {title(s.id)}
                          </span>
                          {s.pages.map((p) => (
                            <button key={p} onClick={() => go(s.id, p)}>
                              第 {p} 页
                            </button>
                          ))}
                        </div>
                      ))}
                    </details>
                  )}
                  {result && result.context === null && t.ids.length > 0 && (
                    <p className="research-muted">本轮未发送论文内容</p>
                  )}
                  {result && result.evidence.length > 0 && (
                    <details className="research-evidence">
                      <summary>已核对 {result.evidence.length} 条原文</summary>
                      {evidence(result.evidence)}
                    </details>
                  )}
                  {result && result.unverified > 0 && (
                    <p className="research-muted">
                      有 {result.unverified}{" "}
                      条引文未能核对，已隐藏。请以原文为准。
                    </p>
                  )}
                  {!waiting && (
                    <div className="research-reply-actions">
                      {text && (
                        <button
                          aria-label="复制回答"
                          title="复制回答"
                          onClick={() => copy(text)}
                        >
                          <Copy />
                        </button>
                      )}
                      {result && (
                        <button
                          aria-label="整理为笔记"
                          title="整理为笔记"
                          onClick={() => note(t)}
                        >
                          <FilePlus2 />
                        </button>
                      )}
                      {!result && t === last && retry && (
                        <button onClick={() => retry(t)}>
                          <RotateCcw />
                          重试
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
      {away && (
        <button
          className="research-bottom"
          title="回到最新"
          aria-label="回到最新"
          onClick={bottom}
        >
          <ArrowDown />
        </button>
      )}
    </div>
  );
}
