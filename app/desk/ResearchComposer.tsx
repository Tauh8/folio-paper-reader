"use client";
import { useState, type RefObject } from "react";
import {
  ArrowUp,
  ChevronDown,
  Folder,
  Laptop,
  Plus,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { type Paper, type Source } from "./data";
import { Dialog } from "./Dialogs";
import { researchModes, scopeError, type ResearchMode } from "./researchScope";

type Props = {
  input: RefObject<HTMLTextAreaElement | null>;
  selected: Paper[];
  choose: () => void;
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
};

export default function ResearchComposer({
  input,
  selected,
  choose,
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
}: Props) {
  const [review, setReview] = useState(false);
  const [hint, setHint] = useState(false);
  const scopeIssue = scopeError(kind, selected);
  const blocked = !enabled
    ? "已暂停 AI 调用，请在用量与权限中开启。"
    : running >= 2
      ? "已有两项任务在运行，请稍后再试。"
      : "";
  const selection =
    selected.length === 1
      ? selected[0].title
      : selected.length
        ? `已选 ${selected.length} 篇文献`
        : "选择文献";
  function submit() {
    if (!question.trim()) {
      setHint(true);
      input.current?.focus();
    } else if (scopeIssue) choose();
    else if (!enabled) permissions();
    else if (!source.configured) settings();
    else if (!blocked) setReview(true);
  }
  return (
    <div className="research-main">
      <div className="research-welcome">
        <svg
          width="52"
          height="52"
          viewBox="0 0 52 52"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M26 18c-5-4-12-5-19-4a2 2 0 0 0-2 2v23c0 1.2 1 2 2.2 1.9Q18 39 26 44q8-5 18.8-3.1C46 41 47 40 47 39V22M26 18v26M26 18l3-1.8" />
          <path d="M39 3c1.4 7 3 8.6 10 10-7 1.4-8.6 3-10 10-1.4-7-3-8.6-10-10 7-1.4 8.6-3 10-10Z" />
        </svg>
        <h1>
          {kind === "compare" ? "想对比哪些研究观点？" : "今天想研究什么问题？"}
        </h1>
      </div>
      <form
        className="research-compose"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {(blocked ||
          (hint && !question.trim()) ||
          (selected.length > 0 && scopeIssue)) && (
          <p role="status">
            {blocked ||
              (hint && !question.trim() ? "请先输入研究问题。" : scopeIssue)}
          </p>
        )}
        <div className="research-context">
          <span>
            <Laptop />
            本机文献库
          </span>
          <button
            type="button"
            title={selection}
            aria-label={selected.length ? "选择文献，" + selection : selection}
            onClick={choose}
          >
            <Folder />
            <span>{selection}</span>
            <ChevronDown />
          </button>
        </div>
        <div className="research-box">
          <textarea
            ref={input}
            rows={2}
            maxLength={1800}
            aria-label="研究问题"
            placeholder={
              kind === "compare" ? "想比较哪些方法、实验或结论？" : "随心输入"
            }
            value={question}
            onChange={(e) => {
              setHint(false);
              changeQuestion(e.target.value);
            }}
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
            <button
              type="button"
              aria-label="添加文献"
              title="添加文献"
              onClick={choose}
            >
              <Plus />
            </button>
            <label className="research-mode">
              <select
                aria-label="研究模式"
                value={kind}
                onChange={(e) => changeMode(e.target.value as ResearchMode)}
              >
                {Object.entries(researchModes).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              <ChevronDown />
            </label>
            {question.length >= 1600 && <small>{question.length}/1800</small>}
            <button
              type="button"
              className="research-model"
              title="模型设置"
              onClick={settings}
            >
              <Zap />
              <span>{source.configured ? source.model : "设置模型"}</span>
            </button>
            <button
              type="button"
              aria-label="查看用量与权限"
              title="用量与权限"
              onClick={permissions}
            >
              <ShieldCheck />
            </button>
            <button
              type="submit"
              className="research-send"
              aria-label="确认发送范围"
              title="发送前确认 · Enter，Shift + Enter 换行"
              disabled={running >= 2}
            >
              <ArrowUp />
            </button>
          </div>
        </div>
      </form>
      {review && (
        <Dialog
          className="studio research-review"
          title="确认发送范围"
          onClose={() => setReview(false)}
        >
          <header>
            <ShieldCheck />
            <h2>确认发送范围</h2>
          </header>
          <section>
            <strong>{question.trim()}</strong>
            <p>
              本次将问题和以下文献的原文片段发送给 {source.model}。每篇最多 4
              段，共 5,000 字。长文从前 96 页与末 12 页中选取。
            </p>
            <ol>
              {selected.map((p) => (
                <li key={p.id}>{p.title}</li>
              ))}
            </ol>
            <small>研究任务只读，关闭工作台后仍会继续运行。</small>
          </section>
          <footer>
            <button onClick={() => setReview(false)}>取消</button>
            <button
              className="primary"
              disabled={
                !!scopeIssue ||
                !!blocked ||
                !source.configured ||
                !question.trim()
              }
              onClick={() => {
                setReview(false);
                run();
              }}
            >
              允许本次发送并开始研究
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
