"use client";
import type { ReactNode, RefObject } from "react";
import {
  ArrowUp,
  BookOpen,
  FilePlus2,
  Files,
  MessagesSquare,
  Columns2,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import FolioSpark from "./FolioSpark";
import { type Paper, type Source } from "./data";
import { researchModes, scopeError, type ResearchMode } from "./researchScope";

type Props = {
  input: RefObject<HTMLTextAreaElement | null>;
  selected: Paper[];
  choose: () => void;
  clear: () => void;
  kind: ResearchMode;
  changeMode: (kind: ResearchMode) => void;
  question: string;
  changeQuestion: (text: string) => void;
  source: Source;
  settings: () => void;
  enabled: boolean;
  running: number;
  permissions: () => void;
  run: () => void;
  stop?: () => void;
  children?: ReactNode;
  status: string;
};

export default function ResearchComposer({
  input,
  selected,
  choose,
  clear,
  kind,
  changeMode,
  question,
  changeQuestion,
  source,
  settings,
  enabled,
  running,
  permissions,
  run,
  stop,
  children,
  status,
}: Props) {
  const issue = scopeError(kind, selected);
  const full = running >= 2 && !stop;
  const attached = selected.length > 0;
  const selection =
    selected.length === 1
      ? selected[0].title
      : "已选 " + selected.length + " 篇文献";
  const hint =
    "将问题和同一范围内最近 6 轮问答发送给 " +
    source.model +
    (attached
      ? "，附带所选文献片段。每篇最多 4 段、5,000 字，从前 96 页与末 12 页中选取。"
      : "，不读取文献库。");
  function submit() {
    if (!question.trim() || stop || full) return;
    if (issue) choose();
    else if (!enabled) permissions();
    else if (!source.configured) settings();
    else {
      run();
      input.current?.focus();
    }
  }
  return (
    <div className="research-main">
      {children || (
        <div className="research-welcome">
          <div className="research-symbol">
            <BookOpen strokeWidth={1.55} />
            <FolioSpark />
          </div>
          <h1>
            {kind === "compare" ? "想对比哪些研究观点？" : "今天想聊点什么？"}
          </h1>
        </div>
      )}
      <form
        className="research-compose"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {(status || issue || !enabled || full) && (
          <p role="status">
            {issue ||
              (!enabled
                ? "已暂停 AI 调用，请在用量与权限中开启。"
                : full
                  ? "已有两段对话正在生成，请稍后再试。"
                  : status)}
          </p>
        )}
        <div className="research-box">
          {attached && (
            <div className="research-attachments">
              <div className="research-chip">
                <button
                  type="button"
                  className="research-sources"
                  title={selected.map((p) => p.title).join("\n")}
                  aria-label={"选择文献，" + selection}
                  onClick={choose}
                >
                  <Files />
                  <span>{selection}</span>
                </button>
                <button
                  type="button"
                  title="移除全部文献"
                  aria-label="移除全部文献"
                  onClick={() => {
                    clear();
                    input.current?.focus();
                  }}
                >
                  <X />
                </button>
              </div>
              <span title={hint}>发送时附带原文片段</span>
            </div>
          )}
          <textarea
            ref={input}
            rows={1}
            maxLength={1800}
            aria-label="研究问题"
            aria-describedby="research-context"
            placeholder={
              kind === "compare"
                ? "想比较哪些方法、实验或结论？"
                : children
                  ? "继续提问…"
                  : attached
                    ? "围绕所选文献提问…"
                    : "给 Folio 发消息…"
            }
            value={question}
            onChange={(e) => changeQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key !== "Enter" ||
                e.shiftKey ||
                e.nativeEvent.isComposing ||
                e.keyCode === 229
              )
                return;
              e.preventDefault();
              if (!e.repeat) submit();
            }}
          />
          <div className="research-actions">
            {selected.length < 2 ? (
              <button
                type="button"
                className="research-add"
                onClick={choose}
                aria-label="选择文献"
                title="从当前文献库选择 PDF"
              >
                <FilePlus2 />
                添加文献
              </button>
            ) : (
              <div className="folio-segment" role="group" aria-label="研究模式">
                {(["ask", "compare"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={kind === mode}
                    onClick={() => changeMode(mode)}
                  >
                    {mode === "ask" ? <MessagesSquare /> : <Columns2 />}
                    {researchModes[mode]}
                  </button>
                ))}
              </div>
            )}
            {question.length >= 1600 && <small>{question.length}/1800</small>}
            <button
              type="button"
              className="research-model"
              aria-label="模型设置"
              title={source.configured ? hint : "设置模型"}
              onClick={settings}
            >
              <SlidersHorizontal />
              <span>{source.configured ? source.model : "设置模型"}</span>
            </button>
            {stop ? (
              <button
                type="button"
                className="research-send"
                aria-label="停止生成"
                title="停止生成"
                onClick={stop}
              >
                <Square fill="currentColor" />
              </button>
            ) : (
              <button
                type="submit"
                className="research-send"
                aria-label="发送消息"
                title="发送 · Enter，Shift + Enter 换行"
                disabled={full || !question.trim()}
              >
                <ArrowUp />
              </button>
            )}
          </div>
          <span hidden id="research-context">
            {hint}
          </span>
        </div>
      </form>
    </div>
  );
}
