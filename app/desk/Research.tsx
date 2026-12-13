"use client";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ArrowLeft,
  PanelRight,
  Folder,
  Copy,
  Download,
  FilePlus2,
  LoaderCircle,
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
import {
  researchModes,
  scopeError,
  type Scope,
  type ResearchMode,
} from "./researchScope";
import { useQuestionInput } from "./useQuestionInput";
import {
  handleTitlebarDoubleClick,
  handleTitlebarMouseDown,
} from "../../lib/desktop-bridge";
import { reference, bibtex, downloadText } from "./references";

type Evidence = Destination & { point: string; quote: string };
type Result = {
  answer: string;
  model: string;
  evidence: Evidence[];
  unverified: number;
};
type Task = {
  id: string;
  ids: string[];
  question: string;
  kind: ResearchMode;
  time: number;
  status: "running" | "stopped" | "failed" | "done";
  error?: string;
  result?: Result;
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
  running: "分析中",
  failed: "未完成",
  stopped: "已停止",
  done: "已完成",
};
export function useResearch(notify: (message: string) => void) {
  const [tasks, setTasks] = useState(() =>
    readLocal<Task[]>("research.tasks", []).map((t) =>
      t.status === "running" ? { ...t, status: "stopped" as const } : t,
    ),
  );
  const jobs = useRef(new Map<string, AbortController>());
  function change(update: (old: Task[]) => Task[]) {
    const current = readLocal<Task[]>("research.tasks", []);
    const next = update(
      current.map((t) =>
        t.status === "running" && !jobs.current.has(t.id)
          ? { ...t, status: "stopped" }
          : t,
      ),
    );
    saveLocal("research.tasks", next);
    setTasks(next);
  }
  async function run(ids: string[], kind: Task["kind"], question: string) {
    const id = crypto.randomUUID(),
      ac = new AbortController();
    jobs.current.set(id, ac);
    const item: Task = {
      id,
      ids,
      kind,
      question,
      time: Date.now(),
      status: "running",
    };
    change((old) => [item, ...old]);
    try {
      await flush();
      const result = await localApi<Result>(
        "research",
        { ids, kind, question, job: id, share: true },
        ac.signal,
      );
      if (!ac.signal.aborted) {
        change((old) =>
          old.map((t) => (t.id === id ? { ...t, status: "done", result } : t)),
        );
        notify("研究任务已完成，可在任务中心查看");
      }
    } catch (e) {
      change((old) =>
        old.map((t) =>
          t.id === id
            ? {
                ...t,
                status: ac.signal.aborted ? "stopped" : "failed",
                error: ac.signal.aborted ? "" : (e as Error).message,
              }
            : t,
        ),
      );
    } finally {
      jobs.current.delete(id);
    }
  }
  function stop(id: string) {
    jobs.current.get(id)?.abort();
    void localApi("research/" + id + "/stop", {}).catch(() => {});
  }
  return {
    tasks,
    run,
    stop,
    remove: (id: string) => change((old) => old.filter((t) => t.id !== id)),
  };
}
const tabs = ["任务中心", "研究笔记", "引用", "用量与权限"] as const;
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
  const [tab, setTab] = useState<ResearchTab>(initial),
    [ids, setIds] = useState(chosen);
  const [kind, setKind] = useState<Task["kind"]>("ask"),
    [question, setQuestion] = useState(() =>
      readLocal<string>("research.draft", ""),
    );
  const questionInput = useQuestionInput(question);
  const [picker, setPicker] = useState<Scope | null>(null);
  const lastTool = useRef<Tool>(initial === "联合研究" ? "任务中心" : initial);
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
  const byId = new Map(papers.map((p) => [p.id, p]));
  const selected = ids.map((id) => byId.get(id)).filter((p): p is Paper => !!p);
  const running = jobs.tasks.filter((t) => t.status === "running").length;
  const toolScope =
    tab === "引用"
      ? "citations"
      : tab === "研究笔记" && !editing
        ? "notes"
        : null;
  useEffect(() => {
    if (!panel) questionInput.current?.focus();
  }, [panel, questionInput]);
  function changeQuestion(value: string) {
    setQuestion(value);
    saveLocal("research.draft", value);
  }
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
        <button
          aria-label={panel ? "收起研究侧栏" : "展开研究侧栏"}
          title={panel ? "收起研究侧栏" : "任务、笔记、引用与权限"}
          aria-expanded={panel}
          onClick={() => switchTab(panel ? "联合研究" : lastTool.current)}
        >
          {running > 0 && <small>{running} 项运行中</small>}
          <PanelRight />
        </button>
      </header>
      <div className="research-body">
        <ResearchComposer
          input={questionInput}
          selected={selected}
          choose={() => setPicker(kind)}
          kind={kind}
          changeMode={setKind}
          question={question}
          changeQuestion={changeQuestion}
          source={source}
          settings={settings}
          enabled={policy.enabled}
          running={running}
          permissions={() => switchTab("用量与权限")}
          run={() => {
            void jobs.run(
              selected.map((p) => p.id),
              kind,
              question.trim(),
            );
            switchTab("任务中心");
            changeQuestion("");
          }}
        />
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
                    <button onClick={() => setIds([])}>清空选择</button>
                  )}
                </div>
              )}
              {tab === "任务中心" && (
                <>
                  {!jobs.tasks.length && (
                    <p>
                      还没有研究任务。选择文献并提问后，进度和结果会出现在这里。
                    </p>
                  )}
                  {jobs.tasks.map((t) => (
                    <article key={t.id} className="research-item">
                      <small>
                        {new Date(t.time).toLocaleString()} · {t.ids.length} 篇
                        · {researchModes[t.kind]} · {statuses[t.status]}{" "}
                        {t.result?.model}
                      </small>
                      <strong>{t.question}</strong>
                      {t.ids.map((id, i) => (
                        <small key={id}>
                          [{i + 1}] {byId.get(id)?.title || "已移出文献库"}
                        </small>
                      ))}
                      {t.status === "running" && (
                        <button onClick={() => jobs.stop(t.id)}>
                          <LoaderCircle className="spin" />
                          停止
                          <Square />
                        </button>
                      )}
                      {t.error && <p role="alert">{t.error}</p>}
                      {t.result && (
                        <>
                          <div className="research-text">{t.result.answer}</div>
                          <small>
                            可回查原文 {t.result.evidence.length} 条 · 覆盖{" "}
                            {new Set(t.result.evidence.map((e) => e.id)).size}/
                            {t.ids.length} 篇
                          </small>
                          {(t.result.unverified > 0 ||
                            new Set(t.result.evidence.map((e) => e.id)).size <
                              t.ids.length) && (
                            <p role="alert">
                              部分证据无法核对，结论请以原文为准。未核对的引文已隐藏。
                            </p>
                          )}
                          {evidence(t.result.evidence)}
                        </>
                      )}
                      {t.status !== "running" && (
                        <div className="studio-actions">
                          {t.result && (
                            <>
                              <button onClick={() => noteFrom(t)}>
                                <FilePlus2 />
                                整理为笔记
                              </button>
                              <button
                                onClick={() => void copy(t.result!.answer)}
                              >
                                复制
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => {
                              setIds(t.ids.filter((id) => byId.has(id)));
                              setKind(t.kind);
                              changeQuestion(t.question);
                              switchTab("联合研究");
                            }}
                          >
                            重新提问
                          </button>
                          <button
                            onClick={() =>
                              confirm === t.id
                                ? jobs.remove(t.id)
                                : setConfirm(t.id)
                            }
                          >
                            {confirm === t.id ? "确认删除" : "删除"}
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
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
                      <button onClick={() => setIds(papers.map((p) => p.id))}>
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
          selected={selected}
          scope={picker}
          close={() => setPicker(null)}
          apply={(next) => {
            setIds(next);
            setPicker(null);
          }}
        />
      )}
    </Dialog>
  );
}
