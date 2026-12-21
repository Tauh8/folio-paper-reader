"use client";
import { useDeferredValue, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowDown,
  Copy,
  FilePlus2,
  Files,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import { useAnswerScroll } from "./useAnswerScroll";
import FolioSpark from "./FolioSpark";
import Markdown from "./Markdown";
import type { Evidence, Task } from "./researchChat";
import type { LiveReply } from "./useResearch";

const empty = () => "";
const idle = () => () => {};
function Reply({
  live,
  count,
  answer,
}: {
  live?: LiveReply;
  count: number;
  answer?: string;
}) {
  const partial = useDeferredValue(
    useSyncExternalStore(live?.subscribe ?? idle, live?.snapshot ?? empty),
  );
  const stage = useSyncExternalStore(
    live?.subscribe ?? idle,
    live?.phase ?? empty,
  );
  const text = live ? partial : answer;
  if (!text && !live) return null;
  return text ? (
    <>
      <Markdown text={text} pending={!!live} />
      {live && stage && (
        <div role="status" className="research-thinking">
          <LoaderCircle className="spin" />
          {stage}
        </div>
      )}
    </>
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
  const last = turns.at(-1);
  const { viewport, content, away, bottom } = useAnswerScroll(last?.id);
  return (
    <div className="research-conversation">
      <div className="research-scroll" ref={viewport}>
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
                          : "已附 " + t.ids.length + " 篇文献"}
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
                  <Reply live={stream} count={t.ids.length} answer={text} />
                  {t.status === "stopped" && (
                    <p className="research-muted">已停止生成</p>
                  )}
                  {t.error && <p role="alert">{t.error}</p>}
                  {result?.context && (
                    <details className="research-evidence scope-report">
                      <summary>
                        {result.context.scanned > 0
                          ? `范围 ${result.context.scanned} 篇`
                          : (result.context.webSearches ?? 0) > 0
                            ? `联网搜索 ${result.context.webSearches} 次`
                            : "范围 0 篇"}
                        {(result.context.cardsUsed ?? 0) > 0 &&
                          ` · 路线图缓存 ${result.context.cardsUsed} 篇`}
                        {result.context.sources.length > 0 &&
                          ` · 精读 ${result.context.sources.length} 篇 PDF`}
                        {result.context.scanned > 0 &&
                          (result.context.webSearches ?? 0) > 0 &&
                          ` · 联网搜索 ${result.context.webSearches} 次`}
                        {(result.context.compactions ?? 0) > 0 &&
                          ` · 上下文压缩 ${result.context.compactions} 次`}
                      </summary>
                      <p className="research-muted">
                        {result.context.scanned === 0 &&
                        (result.context.webSearches ?? 0) > 0 ? (
                          <>
                            通过 DeepSeek 官方联网搜索查询{" "}
                            {result.context.webSearches} 次，引入{" "}
                            {result.context.characters.toLocaleString()}{" "}
                            字公开网页资料
                          </>
                        ) : (
                          <>
                            {(result.context.cardsUsed ?? 0) > 0
                              ? `优先参考 ${result.context.cardsUsed} 篇路线图精读卡片`
                              : "本机检索所选文献"}
                            {result.context.pages > 0
                              ? `，访问 ${result.context.pages.toLocaleString()} 页 PDF 原文`
                              : ""}
                            {(result.context.webSearches ?? 0) > 0
                              ? `，并通过 DeepSeek 联网搜索 ${result.context.webSearches} 次`
                              : ""}
                            ，向模型发送{" "}
                            {result.context.characters.toLocaleString()}{" "}
                            字上下文
                          </>
                        )}
                        {result.context.contextWindow
                          ? `（适配 ${Math.round(result.context.contextWindow / 1000)}K 上下文窗口${
                              (result.context.compactions ?? 0) > 0
                                ? `，智能压缩 ${result.context.compactions} 次`
                                : ""
                            }）`
                          : ""}
                        {result.context.unavailable > 0
                          ? `，另有 ${result.context.unavailable} 篇没有可读正文`
                          : ""}
                        。
                        {result.context.sources.length > 0 &&
                          "点击页码可回看原文。"}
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
