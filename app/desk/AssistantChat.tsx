"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ArrowDown,
  ChevronRight,
  Globe,
  LoaderCircle,
  Plus,
  NotebookPen,
  ArrowUp,
  Square,
  X,
} from "lucide-react";
import { readLocal, saveLocal } from "./data";
import Markdown from "./Markdown";
import { libraryUrl } from "./libraryApi";
import type { Segment } from "./marks";

import { followAnswer, RequestError } from "./chatStream";
import { mergeTurn, type Entry } from "./chatHistory";
import FolioSpark from "./FolioSpark";
import { useAnswerScroll } from "./useAnswerScroll";
import { useQuestionInput } from "./useQuestionInput";

type ChatProps = {
  pid: string;
  page: number;
  ready: boolean;
  quote: string;
  parts: Segment[];
  attach: boolean;
  canInclude: boolean;
  include: () => void;
  detach: () => void;
  go: (page: number, quote?: string) => void;
  note: (text: string, quote: string, parts: Segment[]) => void;
  refresh: (ids: string[]) => void;
  notify: (s: string) => void;
};
export default function AssistantChat({
  pid,
  page,
  ready,
  quote,
  parts,
  attach,
  canInclude,
  include,
  detach,
  go,
  note,
  refresh,
  notify,
}: ChatProps) {
  const [messages, setMessages] = useState<Entry[]>(() =>
    readLocal<Entry[]>("chat." + pid, []).map((m) => {
      if (
        !m.runId &&
        m.incomplete &&
        m.written?.length &&
        (!m.content || m.content.trim() === "已")
      ) {
        return {
          ...m,
          content: "批注已保存。上次回答在确认写入后中断。",
          incomplete: false,
        };
      }
      return m;
    }),
  );
  const [draft, setDraft] = useState(() => readLocal("draft." + pid, "")),
    [busy, setBusy] = useState(false),
    [stage, setStage] = useState(""),
    [error, setError] = useState("");
  const { viewport, content, away, bottom } = useAnswerScroll(
    messages.at(-1)?.id,
  );
  const [writable, setWritable] = useState(() =>
    readLocal("assistant.annotate", false),
  );
  const [webSearch, setWebSearch] = useState(() =>
    readLocal("assistant.webSearch", false),
  );
  const input = useQuestionInput(draft);
  const currentRun = useRef("");
  const ctrl = useRef<AbortController | null>(null);
  const data = useRef(messages),
    active = useRef(true);
  function stop() {
    if (!ctrl.current) return;
    ctrl.current.abort();
    if (currentRun.current)
      void fetch(libraryUrl(pid) + "/chat/" + currentRun.current + "/stop", {
        method: "POST",
        headers: { "X-Reader-Action": "1" },
        keepalive: true,
      }).catch(() => {});
  }
  const writing = useRef<{ base: Entry[]; entry: Entry } | null>(null);
  function persist(flushNow = false) {
    const turn = writing.current;
    if (!turn) return;
    const key = "chat." + pid;
    const entry = { ...turn.entry };
    const user = turn.base.at(-1);
    const commit = () => {
      const stored = readLocal<Entry[]>(key, turn.base.slice(0, -1));
      const history = mergeTurn(stored, user, entry);
      try {
        saveLocal(key, history);
        if (active.current && !ctrl.current) update(history);
      } catch {
        notify("浏览器空间不足，对话暂时只保存在当前页面");
      }
    };
    if (flushNow || !navigator.locks) commit();
    else void navigator.locks.request("whale." + key, commit);
  }
  function update(entries: Entry[]) {
    data.current = entries;
    if (active.current) setMessages(entries);
  }
  async function send(question: string, resume = false) {
    if (!question.trim() || ctrl.current || !ready) return;
    const previous = data.current,
      prior = previous.at(-1);
    const target = resume && prior?.role === "assistant" ? prior : undefined;
    const input: Entry = {
      id: crypto.randomUUID(),
      role: "user",
      content: question,
      quote: attach ? quote : "",
      segments: attach ? parts : [],
    };
    const base = target ? previous.slice(0, -1) : [...previous, input];
    const entry: Entry = {
      ...target,
      id: target?.id || crypto.randomUUID(),
      role: "assistant",
      content: target?.content || "",
      incomplete: true,
      quote: target?.quote || input.quote,
      segments: target?.segments || input.segments,
    };
    entry.runId = crypto.randomUUID();
    entry.attempt = (target?.attempt || 0) + 1;
    entry.prefixLength = entry.content.length;
    entry.stopped = false;
    setDraft("");
    try {
      saveLocal("draft." + pid, "");
    } catch {}
    detach();
    await observe(base, entry, {
      stream_version: 2,
      run_id: entry.runId,
      operation_id: entry.id,
      question,
      history: previous
        .slice(-12)
        .map(({ role, content }) => ({ role, content })),
      page,
      quote: entry.quote,
      segments: entry.segments,
      writable:
        writable &&
        !(resume && (entry.receipts?.length || entry.written?.length)),
      web_search: webSearch,
    });
  }
  async function observe(base: Entry[], entry: Entry, body?: object) {
    if (ctrl.current || !entry.runId) return;
    entry.id ??= crypto.randomUUID();
    const request = new AbortController();
    ctrl.current = request;
    currentRun.current = entry.runId;
    setError("");
    setStage("");
    setBusy(true);
    const prefix = entry.content.slice(0, entry.prefixLength || 0);
    writing.current = { base, entry };
    const paint = () => update([...base, { ...entry }]);
    paint();
    persist();
    let frame = 0,
      lastSave = 0;
    try {
      await followAnswer(
        libraryUrl(pid) + "/chat",
        entry.runId,
        body,
        request.signal,
        (event) => {
          if (!active.current || request.signal.aborted) return;
          entry.content = event.replace
            ? prefix + event.text
            : entry.content + event.text;
          if (event.receipts?.length) {
            const all = new Map((entry.receipts || []).map((r) => [r.id, r]));
            const count = all.size;
            event.receipts.forEach((r) => all.set(r.id, r));
            entry.receipts = [...all.values()];
            if (all.size !== count) refresh(event.receipts.map((r) => r.id));
          }
          entry.incomplete = event.type !== "done";
          entry.stopped = event.type === "stopped" || event.type === "error";
          setStage(event.type === "running" ? event.stage || "" : "");
          setError(
            event.error || (event.type === "stopped" ? "回答已停止" : ""),
          );
          if (!frame)
            frame = requestAnimationFrame(() => {
              frame = 0;
              paint();
              if (Date.now() - lastSave > 950) {
                persist();
                lastSave = Date.now();
              }
            });
        },
        () => {
          if (active.current) setError("正在重新连接原回答…");
        },
      );
    } catch (e) {
      if (active.current && ctrl.current === request) {
        entry.stopped =
          request.signal.aborted ||
          (e instanceof RequestError && e.status === 404);
        setError(request.signal.aborted ? "回答已停止" : (e as Error).message);
      }
    } finally {
      cancelAnimationFrame(frame);
      if (active.current && ctrl.current === request) {
        paint();
        persist();
        ctrl.current = null;
        writing.current = null;
        setStage("");
        setBusy(false);
      }
    }
  }
  const flush = useEffectEvent(persist);
  const recover = useEffectEvent(() => {
    const last = data.current.at(-1);
    if (last?.incomplete && last.runId && !last.stopped)
      void observe(data.current.slice(0, -1), { ...last });
  });
  useEffect(() => {
    active.current = true;
    recover();
    const save = () => flush(true);
    const sync = (event: StorageEvent) => {
      if (event.key === "whale.chat." + pid && !ctrl.current)
        update(readLocal<Entry[]>("chat." + pid, []));
    };
    window.addEventListener("storage", sync);
    window.addEventListener("pagehide", save);
    return () => {
      active.current = false;
      ctrl.current?.abort();
      ctrl.current = null;
      save();
      window.removeEventListener("pagehide", save);
      window.removeEventListener("storage", sync);
    };
  }, [pid]);
  return (
    <div className="assistant-conversation">
      <div className="chat-log" ref={viewport} tabIndex={0}>
        <div ref={content}>
          {!messages.length && (
            <div className="ask-intro">
              <span className="assistant-icon">
                <FolioSpark />
              </span>
              <h3>向这篇论文提问</h3>
              {[
                "这篇论文的核心贡献是什么？",
                "画一张流程图解释本文的研究方法。",
                "实验结果支持哪些结论？",
              ].map((q) => (
                <button key={q} disabled={!ready} onClick={() => send(q)}>
                  {q}
                  <ChevronRight />
                </button>
              ))}
            </div>
          )}
          {messages.map((m, i) => (
            <div key={m.id || i} className={"message " + m.role}>
              <small>
                {m.role === "user" ? (
                  "你"
                ) : (
                  <>
                    <FolioSpark /> 阅读助手
                  </>
                )}
              </small>
              {m.content ? (
                <>
                  <Markdown
                    text={m.content}
                    pending={busy && i === messages.length - 1}
                    go={go}
                  />
                  {busy && i === messages.length - 1 && stage && (
                    <div className="chat-stage" role="status">
                      <LoaderCircle size={13} className="spin" />
                      {stage}
                    </div>
                  )}
                </>
              ) : busy && i === messages.length - 1 ? (
                <span className="chat-thinking" role="status">
                  <LoaderCircle size={14} className="spin" />
                  {stage || (webSearch ? "正在思考与检索…" : "正在查阅论文…")}
                </span>
              ) : (
                <span>尚未收到回答</span>
              )}
              {Array.from(
                new Set([
                  ...(m.written || []),
                  ...(m.receipts || []).map((r) => r.page),
                ]),
              ).map((p) => (
                <button key={p} className="citation" onClick={() => go(p)}>
                  已写入第 {p} 页
                </button>
              ))}
              {m.role === "assistant" &&
                !m.incomplete &&
                !m.written?.length &&
                !m.receipts?.length &&
                !!m.content &&
                !!m.segments?.length &&
                !(busy && i === messages.length - 1) && (
                  <button
                    className="answer-note"
                    onClick={() => note(m.content, m.quote || "", m.segments!)}
                  >
                    <NotebookPen size={14} />
                    将回答批注到选段
                  </button>
                )}
            </div>
          ))}
        </div>
      </div>
      {error && <div className="chat-status">{error}</div>}
      {!busy && messages.at(-1)?.incomplete && (
        <button
          className="continue-answer"
          onClick={() => {
            const last = data.current.at(-1);
            if (!last) return;
            if (last.runId && !last.stopped) {
              void observe(data.current.slice(0, -1), { ...last });
              return;
            }
            void send(
              last.content
                ? "接着上一次中断的位置继续回答，不要重复已经输出的内容。"
                : data.current.at(-2)?.content || "请重新回答。",
              true,
            );
          }}
        >
          {messages.at(-1)?.runId && !messages.at(-1)?.stopped
            ? "重新连接"
            : "继续回答"}
        </button>
      )}
      <div className="composer">
        {away && (
          <button className="chat-latest" onClick={bottom}>
            <ArrowDown size={13} />
            回到最新
          </button>
        )}

        {attach && quote && (
          <div className="attached">
            <span>{quote}</span>
            <button aria-label="移除选段" onClick={detach}>
              <X />
            </button>
          </div>
        )}
        <textarea
          ref={input}
          rows={1}
          aria-label="输入论文问题"
          placeholder={
            attach && quote
              ? "围绕选段提问…"
              : webSearch
                ? "就论文或知识提问（已联网）…"
                : "就论文或相关知识提问…"
          }
          value={draft}
          maxLength={3000}
          onChange={(e) => {
            setDraft(e.target.value);
            try {
              saveLocal("draft." + pid, e.target.value);
            } catch {}
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              e.nativeEvent.keyCode !== 229 &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void send(draft);
            }
          }}
        />
        <div className="composer-actions">
          {!attach && (
            <button
              type="button"
              className="add-excerpt"
              onClick={include}
              disabled={!canInclude}
              aria-label={
                canInclude ? "引用原文" : "引用原文（请先在论文中选择文字）"
              }
              title={canInclude ? "引用当前选段" : "请先在论文中选择文字"}
            >
              <Plus />
              <span>引用原文</span>
            </button>
          )}
          <button
            type="button"
            className="annotate-toggle"
            aria-pressed={writable}
            aria-label={writable ? "允许批注（已开启）" : "允许批注"}
            title={
              writable
                ? "已允许助手在这篇 PDF 上添加批注，点击关闭"
                : "允许助手按你的要求在这篇 PDF 上添加批注"
            }
            onClick={() => {
              setWritable((prev) => {
                const next = !prev;
                saveLocal("assistant.annotate", next);
                return next;
              });
            }}
          >
            <NotebookPen size={13} />
            <span>允许批注</span>
          </button>
          <button
            type="button"
            className="web-search-toggle"
            aria-pressed={webSearch}
            aria-label={webSearch ? "联网搜索（已开启）" : "联网搜索"}
            title={
              webSearch
                ? "已开启联网搜索，点击关闭"
                : "开启联网搜索，补充背景知识与最新资料"
            }
            onClick={() => {
              setWebSearch((prev) => {
                const next = !prev;
                saveLocal("assistant.webSearch", next);
                return next;
              });
            }}
          >
            <Globe size={13} />
            <span>联网搜索</span>
          </button>
          {draft.length > 2600 && <small>{draft.length}/3000</small>}
          {busy ? (
            <button className="send" aria-label="停止生成" onClick={stop}>
              <Square />
            </button>
          ) : (
            <button
              className="send"
              aria-label="发送问题"
              title="Enter 发送，Shift + Enter 换行"
              disabled={!draft.trim() || !ready}
              onClick={() => send(draft)}
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
