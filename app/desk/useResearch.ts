import { useRef, useState } from "react";
import { type Source, readLocal, saveLocal } from "./data";
import { localApi, flush } from "./workspace";
import { readEvents } from "./chatStream";
import {
  providerId,
  recentHistory,
  threadId,
  type ResearchResult,
  type Task,
} from "./researchChat";

type Event =
  | { type: "running"; text: string; stage?: string }
  | { type: "error"; error: string }
  | { type: "stopped" }
  | { type: "done"; result: ResearchResult };

// Only a visible reply subscribes to deltas. Persist one final record instead
// of re-rendering the whole library and saving the workspace for every token.
export class LiveReply {
  private text = "";
  private listeners = new Set<() => void>();
  controller = new AbortController();
  snapshot = () => this.text;
  private stage = "";
  phase = () => this.stage;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  append(delta: string, stage?: string) {
    if (stage) this.stage = stage;
    else if (delta) this.stage = "";
    this.text += delta;
    for (const notify of this.listeners) notify();
  }
}

const saved = () => readLocal<Task[]>("research.tasks", []);
export function useResearch() {
  const jobs = useRef(new Map<string, LiveReply>());
  const [tasks, setTasks] = useState(() =>
    saved().map((t) =>
      t.status === "running" ? { ...t, status: "stopped" as const } : t,
    ),
  );

  function change(update: (old: Task[]) => Task[]) {
    const next = update(
      saved().map((t) =>
        t.status === "running" && !jobs.current.has(t.id)
          ? { ...t, status: "stopped" }
          : t,
      ),
    );
    saveLocal("research.tasks", next);
    setTasks(next);
  }

  async function execute(
    task: Task,
    live: LiveReply,
    source: Source,
    previous: Task[],
  ) {
    const { id, ids, question, webSearch } = task;
    const { signal } = live.controller;
    function finish(update: Partial<Task>) {
      change((old) => old.map((t) => (t.id === id ? { ...t, ...update } : t)));
    }
    try {
      const provider = await providerId(source);
      const history = recentHistory(previous, threadId(task), ids, provider);
      await flush();
      signal.throwIfAborted();
      const response = await fetch("/api/library/research", {
        method: "POST",
        headers: { "X-Reader-Action": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          job: id,
          ids,
          question,
          history,
          stream: true,
          progress: true,
          share: ids.length > 0,
          web_search: !!webSearch,
          target: [source.base, source.model],
        }),
        signal,
        cache: "no-store",
      });
      let result: ResearchResult | undefined;
      await readEvents<Event>(response, (event) => {
        if (event.type === "running") live.append(event.text, event.stage);
        else if (event.type === "error") throw Error(event.error);
        else if (event.type === "stopped") live.controller.abort();
        else result = event.result;
      });
      signal.throwIfAborted();
      if (!result) throw Error("未收到完整回答，请重试");
      finish({ status: "done", provider, result });
    } catch (e) {
      finish({
        status: signal.aborted ? "stopped" : "failed",
        partial: live.snapshot(),
        error: signal.aborted ? "" : (e as Error).message,
      });
    } finally {
      jobs.current.delete(id);
    }
  }
  function run(
    thread: string,
    ids: string[],
    question: string,
    source: Source,
    retry?: string,
    webSearch = false,
  ) {
    const previous = saved();
    if (
      !question.trim() ||
      jobs.current.size >= 2 ||
      previous.some((t) => threadId(t) === thread && jobs.current.has(t.id))
    )
      return false;
    const id = crypto.randomUUID();
    const task: Task = {
      id,
      thread,
      ids,
      question,
      time: Date.now(),
      status: "running",
      ...(webSearch ? { webSearch: true } : {}),
    };
    const live = new LiveReply();
    jobs.current.set(id, live);
    change((old) => [
      task,
      ...old.filter(
        (t) => t.id !== retry || threadId(t) !== thread || t.status === "done",
      ),
    ]);
    void execute(task, live, source, previous);
    return true;
  }
  function stop(id: string) {
    jobs.current.get(id)?.controller.abort();
    void localApi("research/" + id + "/stop", {}).catch(() => {});
  }
  return {
    tasks,
    run,
    stop,
    live: (id: string) => jobs.current.get(id),
    remove: (thread: string) =>
      change((old) => old.filter((t) => threadId(t) !== thread)),
  };
}
