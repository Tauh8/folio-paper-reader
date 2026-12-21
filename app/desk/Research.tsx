"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ArrowLeft,
  PanelRight,
  Folder,
  Copy,
  Download,
  FilePlus2,
  SquarePen,
  Trash2,
  Square,
} from "lucide-react";
import { readLocal, saveLocal, type Paper, type Source } from "./data";
import { localApi, flush } from "./workspace";
import { action } from "./libraryApi";
import { type LibraryInfo, pageLabel, markNames } from "./marks";
import { type Destination, locate } from "./Find";
import { Dialog } from "./Dialogs";
import ResearchComposer from "./ResearchComposer";
import ResearchPapers from "./ResearchPapers";
import ResearchConversation from "./ResearchConversation";
import {
  conversations,
  samePapers,
  type Evidence,
  type Task,
} from "./researchChat";
import type { useResearch } from "./useResearch";
import { scopeError, type Scope } from "./researchScope";
import { useQuestionInput } from "./useQuestionInput";
import {
  handleTitlebarDoubleClick,
  handleTitlebarMouseDown,
} from "../../lib/desktop-bridge";
import WindowControls from "./WindowControls";
import { reference, bibtex, downloadText } from "./references";

type Composer = {
  thread: string;
  ids: string[];
  question: string;
};
type Note = {
  id: string;
  ids: string[];
  text: string;
  title: string;
  evidence: Evidence[];
};
type ModelUsage = {
  model: string;
  calls: number;
  input: number;
  output: number;
  estimates: number;
  finished: number;
};
const defaults = { enabled: true, limit: 0, input: 0, output: 0 };
type Policy = typeof defaults;
const statuses = {
  running: "生成中",
  failed: "未完成",
  stopped: "已停止",
  done: "已完成",
};
const tabs = ["对话历史", "研究笔记", "引用", "用量与权限"] as const;
type Tool = (typeof tabs)[number];
export type ResearchTab = Tool | "联合研究";
type Props = {
  initial: ResearchTab;
  papers: Paper[];
  chosen: string[];
  jobs: ReturnType<typeof useResearch>;
  close: () => void;
  jump: (target: Destination) => void;
  source: Source;
  settings: () => void;
};
export default function Research({
  initial,
  papers,
  chosen,
  jobs,
  close,
  jump,
  source,
  settings,
}: Props) {
  const byId = new Map(papers.map((p) => [p.id, p]));
  const groups = useMemo(() => conversations(jobs.tasks), [jobs.tasks]);
  function restore(thread: string, requested?: string[]): Composer {
    const last = groups.get(thread)?.at(-1);
    const draft = readLocal<Record<string, Composer>>("research.inputs", {})[
      thread
    ];
    const ids = (requested ?? draft?.ids ?? last?.ids ?? []).filter((id) =>
      byId.has(id),
    );
    return {
      thread,
      ids,
      question:
        draft?.question ??
        (thread ? "" : readLocal<string>("research.draft", "")),
    };
  }
  const [composer, setComposer] = useState(() => {
    const saved = readLocal("research.active", "");
    const previous = restore(groups.has(saved) ? saved : "");
    return initial === "联合研究" &&
      chosen.length &&
      !samePapers(chosen, previous.ids)
      ? restore("", chosen)
      : previous;
  });
  const { thread, ids: attached, question } = composer;
  const turns = groups.get(thread) ?? [];
  const last = turns.at(-1);
  const [tab, setTab] = useState<ResearchTab>(initial);
  // Selecting a bibliography or collecting notes must not attach those papers to chat.
  const [toolIds, setToolIds] = useState<string[] | null>(
    initial === "联合研究" ? null : chosen,
  );
  const ids = toolIds ?? attached;
  const toPapers = (list: string[]) =>
    list.map((id) => byId.get(id)).filter((p): p is Paper => !!p);
  const selected = toPapers(ids);
  const chatPapers = toPapers(attached);
  const questionInput = useQuestionInput(question);
  const [picker, setPicker] = useState<Scope | null>(null);
  const lastTool = useRef<Tool>(initial === "联合研究" ? "对话历史" : initial);
  const panel = tab !== "联合研究";
  const [status, setStatus] = useState(""),
    [query, setQuery] = useState("");
  const [notes, setNotes] = useState(() =>
      readLocal<Note[]>("research.notes", []),
    ),
    [editing, setEditing] = useState(() =>
      readLocal<Note | null>("research.noteDraft", null),
    ),
    [confirm, setConfirm] = useState("");
  const [policy, setPolicy] = useState(() => ({
      ...defaults,
      ...readLocal<Partial<Policy>>("ai.policy", {}),
    })),
    [usage, setUsage] = useState<ModelUsage[]>([]);
  const [busy, setBusy] = useState(false);
  const [webSearch, setWebSearch] = useState(() =>
    readLocal("research.webSearch", false),
  );
  function toggleWebSearch() {
    setWebSearch((prev) => {
      const next = !prev;
      saveLocal("research.webSearch", next);
      return next;
    });
  }
  const running = jobs.tasks.filter((t) => t.status === "running").length;
  const toolScope =
    tab === "引用"
      ? "citations"
      : tab === "研究笔记" && !editing
        ? "notes"
        : null;
  useEffect(() => {
    if (!panel) questionInput.current?.focus();
  }, [panel, thread, questionInput]);
  function remember(id: string, value?: Composer) {
    const drafts = {
      ...readLocal<Record<string, Composer>>("research.inputs", {}),
    };
    if (value) drafts[id] = value;
    else delete drafts[id];
    saveLocal("research.inputs", drafts);
    if (!id) saveLocal("research.draft", "");
  }
  function updateComposer(patch: Partial<Composer>) {
    const next = { ...composer, ...patch };
    setComposer(next);
    remember(thread, next);
    saveLocal("research.active", thread);
    if (!panel) setStatus("");
  }
  function openChat(id: string) {
    setComposer(restore(id));
    setToolIds(null);
    saveLocal("research.active", id);
    switchTab("联合研究");
    questionInput.current?.focus();
  }
  function send(retry?: Task) {
    const id = thread || crypto.randomUUID();
    const papers = chatPapers.map((p) => p.id);
    if (
      !jobs.run(
        id,
        papers,
        retry?.question ?? question.trim(),
        source,
        retry?.id,
        retry?.webSearch ?? webSearch,
      )
    )
      return;
    if (!retry) {
      remember(thread);
      setComposer({ ...composer, thread: id, question: "", ids: papers });
    }
    saveLocal("research.active", id);
    if (tab === "对话历史") switchTab("联合研究");
    setStatus("");
  }
  useEffect(() => {
    if (!status || panel) return;
    const timer = window.setTimeout(() => setStatus(""), 2600);
    return () => clearTimeout(timer);
  }, [status, panel]);
  useEffect(() => {
    if (tab !== "用量与权限") return;
    void localApi<{ models: ModelUsage[] }>("usage", {})
      .then((data) => setUsage(data.models))
      .catch((e) => setStatus(e.message));
  }, [tab, running]);
  function edit(value: Note | null) {
    setEditing(value);
    saveLocal("research.noteDraft", value);
  }
  function save(next: Note[]) {
    saveLocal("research.notes", next);
    setNotes(next);
    edit(null);
    setConfirm("");
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("已复制");
    } catch {
      setStatus("无法访问剪贴板，可选中文字复制");
    }
  }
  async function view(e: Evidence) {
    if (!byId.has(e.id)) {
      setStatus("该文献已移至回收站或不在当前库中");
      return;
    }
    try {
      jump(e.quote ? await locate(e.id, e.page, e.quote, true) : e);
    } catch {
      setStatus("原文无法唯一核对，请打开对应页检查。");
    }
  }
  function evidence(rows: Evidence[]) {
    return rows.map((e, i) => (
      <button
        className="hit evidence"
        key={i}
        onClick={() => void view(e)}
        title="前往已核对的原文"
      >
        <span>
          <strong>{e.point}</strong>
          {e.quote}
          <small>
            {byId.get(e.id)?.title || "已移出文献库"} · 第 {e.page} 页
          </small>
        </span>
        <ArrowUpRight />
      </button>
    ));
  }
  function noteFrom(task?: Task) {
    if (editing) {
      switchTab("研究笔记");
      setStatus("已恢复上次的草稿，保存或取消后可整理新笔记。");
      return;
    }
    const result = task?.result;
    const text = result?.answer || "";
    edit({
      id: crypto.randomUUID(),
      ids: task?.ids ?? ids,
      title: task?.question ?? "",
      text,
      evidence: result?.evidence || [],
    });
    switchTab("研究笔记");
    setQuery("");
    setStatus("");
  }
  async function collect() {
    setBusy(true);
    try {
      const text: string[] = [],
        refs: Evidence[] = [];
      for (const p of selected) {
        const { marks } = await action<LibraryInfo>(p.id, "/marks");
        if (!marks.length) continue;
        text.push("## " + p.title);
        for (const m of marks.sort(
          (a, b) => a.segments[0].page - b.segments[0].page,
        )) {
          const first = m.segments[0];
          text.push(
            [pageLabel(m.segments), markNames[m.kind], m.quote, m.text]
              .filter(Boolean)
              .join(" · "),
          );
          if (first.rects.length)
            refs.push({
              id: p.id,
              page: first.page,
              rects: first.rects,
              quote: "",
              point: m.text || m.quote || markNames[m.kind],
            });
        }
      }
      if (!text.length) {
        setStatus("所选文献暂无 Folio 批注");
        return;
      }
      edit({
        id: crypto.randomUUID(),
        title: selected.length === 1 ? selected[0].title : "联合阅读摘录",
        ids,
        text: text.join("\n\n"),
        evidence: refs,
      });
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function exportNotes(list: Note[]) {
    downloadText(
      "Folio-notes.md",
      list
        .map((n) =>
          [
            "# " + n.title,
            n.text,
            ...n.evidence.map(
              (e) =>
                "> " +
                (e.quote || e.point) +
                "\n\n" +
                (byId.get(e.id)?.title || e.id) +
                " · 第 " +
                e.page +
                " 页",
            ),
            ...n.ids
              .map((id) => byId.get(id))
              .filter((p): p is Paper => !!p)
              .map(reference),
          ].join("\n\n"),
        )
        .join("\n\n---\n\n"),
    );
  }
  function switchTab(next: ResearchTab) {
    setTab(next);
    setConfirm("");
    setStatus("");
    if (next !== "联合研究") lastTool.current = next;
  }
  const filtered = notes.filter((n) =>
    (
      n.title +
      " " +
      n.text +
      " " +
      n.ids.map((id) => byId.get(id)?.title || "").join(" ")
    )
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <Dialog
      className="studio research"
      title="研究工作台"
      onClose={() => (panel ? switchTab("联合研究") : close())}
    >
      <header
        className="research-bar"
        onMouseDown={handleTitlebarMouseDown}
        onDoubleClick={handleTitlebarDoubleClick}
      >
        <button
          aria-label="返回上一个页面"
          title="关闭研究工作台"
          onClick={close}
        >
          <ArrowLeft /> 研究工作台
        </button>
        <div className="research-tools">
          <button
            aria-label="新对话"
            title="新对话"
            onClick={() => {
              remember("");
              openChat("");
            }}
          >
            <SquarePen />
            <span>新对话</span>
          </button>
          <button
            aria-label={panel ? "收起研究侧栏" : "展开研究侧栏"}
            title={panel ? "收起研究侧栏" : "对话历史、笔记、引用与权限"}
            aria-expanded={panel}
            onClick={() => switchTab(panel ? "联合研究" : lastTool.current)}
          >
            {running > 0 && <small>{running} 项运行中</small>}
            <PanelRight />
          </button>
        </div>
        <WindowControls />
      </header>
      <div className="research-body">
        <ResearchComposer
          input={questionInput}
          selected={chatPapers}
          choose={() => setPicker("ask")}
          clear={() => updateComposer({ ids: [] })}
          question={question}
          changeQuestion={(question) => updateComposer({ question })}
          source={source}
          settings={settings}
          enabled={policy.enabled}
          running={running}
          permissions={() => switchTab("用量与权限")}
          run={() => send()}
          webSearch={webSearch}
          toggleWebSearch={toggleWebSearch}
          stop={
            last?.status === "running" ? () => jobs.stop(last.id) : undefined
          }
          status={panel ? "" : status}
        >
          {turns.length > 0 && (
            <ResearchConversation
              key={thread}
              turns={turns}
              live={jobs.live}
              title={(id) => byId.get(id)?.title ?? "已移出文献库"}
              evidence={evidence}
              go={(id, page) =>
                void view({ id, page, quote: "", point: "", rects: [] })
              }
              note={noteFrom}
              copy={copy}
              retry={
                last &&
                samePapers(
                  last.ids,
                  chatPapers.map((p) => p.id),
                ) &&
                !scopeError("ask", chatPapers) &&
                policy.enabled &&
                source.configured &&
                running < 2
                  ? send
                  : undefined
              }
            />
          )}
        </ResearchComposer>
        {panel && (
          <aside className="research-panel" aria-label="研究侧栏">
            <nav className="folio-segment" aria-label="研究工具">
              {tabs.map((t) => (
                <button
                  key={t}
                  aria-pressed={t === tab}
                  onClick={() => switchTab(t)}
                >
                  {t}
                </button>
              ))}
            </nav>
            <section key={tab}>
              {status && (
                <p role="status" className="research-status">
                  {status}
                </p>
              )}
              {toolScope && (
                <div className="studio-actions">
                  <button onClick={() => setPicker(toolScope)}>
                    <Folder />
                    {selected.length
                      ? "已选 " + selected.length + " 篇"
                      : "选择文献"}
                  </button>
                  {selected.length > 0 && (
                    <button onClick={() => setToolIds([])}>清空选择</button>
                  )}
                </div>
              )}
              {tab === "对话历史" && (
                <>
                  {!groups.size && <p>开始对话后，可以在这里继续提问。</p>}
                  {Array.from(groups, ([id, dialog]) => {
                    const latest = dialog.at(-1)!;
                    return (
                      <div className="research-history" key={id}>
                        <button
                          className="research-preview"
                          aria-current={id === thread ? "true" : undefined}
                          onClick={() => openChat(id)}
                        >
                          <strong>{dialog[0].question}</strong>
                          <small>
                            {new Date(latest.time).toLocaleString()} ·{" "}
                            {dialog.length} 轮
                            {latest.status !== "done" &&
                              " · " + statuses[latest.status]}
                          </small>
                        </button>
                        {latest.status === "running" ? (
                          <button
                            aria-label="停止生成"
                            title="停止生成"
                            onClick={() => jobs.stop(latest.id)}
                          >
                            <Square />
                          </button>
                        ) : (
                          <button
                            title="删除对话"
                            aria-label={
                              confirm === id ? "确认删除" : "删除对话"
                            }
                            onClick={() => {
                              if (confirm !== id) {
                                setConfirm(id);
                                return;
                              }
                              jobs.remove(id);
                              remember(id);
                              if (thread === id) openChat("");
                              setConfirm("");
                            }}
                          >
                            {confirm === id ? "确认删除" : <Trash2 />}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
              {tab === "研究笔记" &&
                (editing ? (
                  <>
                    <input
                      aria-label="笔记标题"
                      placeholder="笔记标题"
                      value={editing.title}
                      onChange={(e) =>
                        edit({ ...editing, title: e.target.value })
                      }
                    />
                    <textarea
                      aria-label="笔记正文"
                      rows={10}
                      placeholder="记录想法，可用 #标签 整理"
                      value={editing.text}
                      onChange={(e) =>
                        edit({ ...editing, text: e.target.value })
                      }
                    />
                    <div className="studio-actions">
                      <button
                        className="primary"
                        disabled={!editing.text.trim()}
                        onClick={() =>
                          save([
                            {
                              ...editing,
                              title: editing.title.trim() || "未命名笔记",
                            },
                            ...notes.filter((n) => n.id !== editing.id),
                          ])
                        }
                      >
                        保存笔记
                      </button>
                      <button onClick={() => edit(null)}>取消</button>
                      <small>草稿自动保存在本机</small>
                    </div>
                    {evidence(editing.evidence)}
                  </>
                ) : (
                  <>
                    <div className="studio-actions">
                      <button onClick={() => noteFrom()}>
                        <FilePlus2 />
                        新建笔记
                      </button>
                      <button
                        disabled={!!scopeError("notes", selected) || busy}
                        title={scopeError("notes", selected)}
                        onClick={() => void collect()}
                      >
                        {busy ? "正在收集…" : "汇总所选 PDF 批注"}
                      </button>
                      <button
                        disabled={!filtered.length}
                        onClick={() => exportNotes(filtered)}
                      >
                        <Download />
                        导出 Markdown
                      </button>
                    </div>
                    <input
                      type="search"
                      placeholder="搜索笔记、标签或关联文献"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {!filtered.length && (
                      <p>
                        暂无匹配的笔记。可从研究结果或最多 6
                        篇文献的批注中整理。
                      </p>
                    )}
                    {filtered.map((n) => (
                      <article key={n.id} className="research-item">
                        <strong>{n.title}</strong>
                        <p>{n.text.slice(0, 200)}</p>
                        <small>
                          {n.ids.length} 篇关联文献 · {n.evidence.length} 条引文
                        </small>
                        <div className="studio-actions">
                          <button onClick={() => edit(n)}>查看与编辑</button>
                          <button onClick={() => exportNotes([n])}>导出</button>
                          <button
                            onClick={() =>
                              confirm === n.id
                                ? save(notes.filter((x) => x.id !== n.id))
                                : setConfirm(n.id)
                            }
                          >
                            {confirm === n.id ? "确认删除" : "删除"}
                          </button>
                        </div>
                      </article>
                    ))}
                  </>
                ))}
              {tab === "引用" && (
                <>
                  <div className="studio-actions">
                    <button
                      className="primary"
                      disabled={!selected.length}
                      onClick={() =>
                        downloadText("Folio.bib", bibtex(selected))
                      }
                    >
                      <Download />
                      导出 BibTeX
                    </button>
                    <button
                      disabled={!selected.length}
                      onClick={() =>
                        void copy(selected.map(reference).join("\n"))
                      }
                    >
                      <Copy />
                      复制参考文献
                    </button>
                    {!selected.length && (
                      <button
                        onClick={() => setToolIds(papers.map((p) => p.id))}
                      >
                        选择全库
                      </button>
                    )}
                  </div>
                  {selected.slice(0, 80).map((p, i) => (
                    <div className="studio-row" key={p.id}>
                      <p>
                        [{i + 1}] {reference(p)}
                      </p>
                      <button onClick={() => void copy(bibtex([p]))}>
                        复制 BibTeX
                      </button>
                    </div>
                  ))}
                  {selected.length > 80 && (
                    <p>仅预览前 80 篇，导出包含全部所选文献。</p>
                  )}
                </>
              )}
              {tab === "用量与权限" && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={policy.enabled}
                      onChange={(e) =>
                        setPolicy({ ...policy, enabled: e.target.checked })
                      }
                    />
                    允许 Folio 向已配置的模型发起请求
                  </label>
                  <p>
                    关闭后将阻止新的模型请求，包括划词翻译、问答和路线图。文中批注写入权限在单篇问答框单独控制。
                  </p>
                  <div className="price-fields">
                    {(["limit", "input", "output"] as const).map((key, i) => (
                      <label key={key}>
                        {
                          [
                            "每日调用上限",
                            "输入单价 / 百万 token",
                            "输出单价 / 百万 token",
                          ][i]
                        }
                        <input
                          type="number"
                          min={0}
                          step={i === 0 ? 1 : 0.01}
                          value={policy[key]}
                          onChange={(e) =>
                            setPolicy({
                              ...policy,
                              [key]: Math.max(
                                0,
                                i
                                  ? Number(e.target.value)
                                  : Math.floor(Number(e.target.value)),
                              ),
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <div className="studio-actions">
                    <button
                      className="primary"
                      onClick={async () => {
                        saveLocal("ai.policy", policy);
                        try {
                          await flush();
                          setStatus("已保存使用策略");
                        } catch (e) {
                          setStatus((e as Error).message);
                        }
                      }}
                    >
                      保存设置
                    </button>
                    <small>上限为 0 时不限制。单价使用你自己的计费币种。</small>
                  </div>
                  <strong>
                    今日用量 · {usage.reduce((n, m) => n + m.calls, 0)}{" "}
                    次模型调用
                  </strong>
                  {usage.map((m) => (
                    <div key={m.model} className="studio-row">
                      <div>
                        <strong>{m.model}</strong>
                        <small>
                          {m.calls} 次 · 输入 {m.input.toLocaleString()} / 输出{" "}
                          {m.output.toLocaleString()} token · 含 {m.estimates}{" "}
                          次估算
                        </small>
                      </div>
                      <span>
                        {policy.input + policy.output
                          ? "预估费用 " +
                            (
                              (m.input * policy.input +
                                m.output * policy.output) /
                              1e6
                            ).toFixed(4)
                          : "未设置单价"}
                      </span>
                    </div>
                  ))}
                  <p>
                    按本机日期统计。每轮工具调用可能包含多次请求，失败与取消也计入上限。优先使用模型返回的用量，缺失时按字符估算。所有模型使用上方单价估算，实际费用以服务商账单为准。
                  </p>
                </>
              )}
            </section>
          </aside>
        )}
      </div>
      {picker && (
        <ResearchPapers
          papers={papers}
          selected={
            picker === "notes" || picker === "citations" ? selected : chatPapers
          }
          scope={picker}
          close={() => setPicker(null)}
          apply={(next) => {
            if (picker === "notes" || picker === "citations") setToolIds(next);
            else {
              updateComposer({ ids: next });
              setToolIds(null);
            }
            setPicker(null);
          }}
        />
      )}
    </Dialog>
  );
}
