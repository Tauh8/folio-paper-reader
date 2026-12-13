"use client";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ChevronRight,
  MessagesSquare,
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

function fitQuestion(area: HTMLTextAreaElement) {
  if (!area.clientWidth) return;
  area.style.height = "auto";
  area.style.height = area.scrollHeight + "px";
}

type ChatProps = {
  pid: string;
  page: number;
  ready: boolean;
  quote: string;
  parts: Segment[];
  attach: boolean;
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
    [error, setError] = useState(""),
    [follow, setFollow] = useState(true);
  const [writable, setWritable] = useState(() =>
    readLocal("assistant.annotate", false),
  );
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (input.current) fitQuestion(input.current);
  }, [draft]);
  useLayoutEffect(() => {
    const area = input.current;
    if (!area) return;
    let width = area.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (width === area.clientWidth) return;
      width = area.clientWidth;
      // A height write here would resize the observed composer and chat
      // log during the same WebKit delivery, especially on first reveal.
      cancelAnimationFrame(frame);
      if (width) frame = requestAnimationFrame(() => fitQuestion(area));
    });
    observer.observe(area.parentElement!);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  const currentRun = useRef("");
  const ctrl = useRef<AbortController | null>(null),
    scroll = useRef<HTMLDivElement>(null),
    log = useRef<HTMLDivElement>(null),
    pinned = useRef(true);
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
  function pin(value: boolean) {
    pinned.current = value;
    setFollow(value);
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
  useLayoutEffect(() => {
    const el = scroll.current,
      content = log.current;
    if (!el || !content) return;
    const stick = () => {
      if (pinned.current && el.clientHeight) el.scrollTop = el.scrollHeight;
    };
    const observer = new ResizeObserver(stick);
    observer.observe(content);
    observer.observe(el);
    stick();
    return () => observer.disconnect();
  }, []);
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
    if (!resume) pin(true);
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
    });
  }
  async function observe(base: Entry[], entry: Entry, body?: object) {
    if (ctrl.current || !entry.runId) return;
    entry.id ??= crypto.randomUUID();
    const request = new AbortController();
    ctrl.current = request;
    currentRun.current = entry.runId;
    setError("");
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
      <div
        className="chat-log"
        ref={scroll}
        tabIndex={0}
        onWheel={(e) => {
          if (e.deltaY < 0) pin(false);
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          pin(el.scrollHeight - el.clientHeight - el.scrollTop < 4);
        }}
      >
        <div ref={log}>
          {!messages.length && (
            <div className="ask-intro">
              <span className="assistant-icon">
                <MessagesSquare />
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
              <small>{m.role === "user" ? "你" : "阅读助手"}</small>
              {m.content ? (
                <Markdown
                  text={m.content}
                  pending={busy && i === messages.length - 1}
                  go={go}
                />
              ) : (
                <span>{busy ? "正在查阅论文…" : "尚未收到回答"}</span>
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
        {!follow && (
          <button
            className="chat-latest"
            onClick={() => {
              pin(true);
              if (scroll.current)
                scroll.current.scrollTop = scroll.current.scrollHeight;
            }}
          >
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
          placeholder={attach && quote ? "围绕选段提问…" : "就这篇论文提问…"}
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
          <label title="允许助手按你的要求在这篇 PDF 上添加笔记">
            <input
              type="checkbox"
              checked={writable}
              onChange={(e) => {
                setWritable(e.target.checked);
                saveLocal("assistant.annotate", e.target.checked);
              }}
            />
            <i aria-hidden="true" />
            允许文中批注
          </label>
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
