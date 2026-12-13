import { useCallback, useEffect, useRef, useState } from "react";
import { action } from "./libraryApi";
import {
  replaceMarks,
  replay,
  type Gesture,
  type Mark,
  type LibraryInfo,
} from "./marks";

type Direction = "undo" | "redo";
function newHistory() {
  return { undo: [] as Gesture[], redo: [] as Gesture[] };
}
function record(history: ReturnType<typeof newHistory>, gesture: Gesture) {
  history.undo.push(gesture);
  if (history.undo.length > 100) history.undo.shift();
  history.redo.length = 0;
}

// Keep the same serial queue on a rapid tab switch, including pending ink.
const tabs = new Map<string, ReturnType<typeof makeTab>>();
function makeTab() {
  return {
    marks: [] as Mark[],
    history: newHistory(),
    queue: Promise.resolve(),
  };
}
function tabFor(id: string) {
  const tab = tabs.get(id) ?? makeTab();
  tabs.delete(id);
  tabs.set(id, tab);
  if (tabs.size > 32) tabs.delete(tabs.keys().next().value!);
  return tab;
}
export function useMarkStore(
  pid: string,
  ready: boolean,
  notify: (text: string) => void,
) {
  const [info, setInfo] = useState<LibraryInfo>({
    marks: [],
    desktop: null,
    source: false,
  });
  const tab = useRef(makeTab());
  const [can, setCan] = useState({ undo: false, redo: false });
  const [pending, setPending] = useState<Mark[]>([]);
  const [writing, setWriting] = useState(0);
  const changes = useRef<BroadcastChannel | null>(null);

  const mounted = useRef(false);
  // Reads share the write queue: a slow focus refresh must never roll back a
  // more recent local update or discard newly delivered assistant notes.
  const enqueue = useCallback(<T>(task: () => Promise<T>) => {
    const job = tab.current.queue.then(task);
    tab.current.queue = job.then(
      () => {},
      () => {},
    );
    return job;
  }, []);
  const status = useCallback(() => {
    if (mounted.current)
      setCan({
        undo: !!tab.current.history.undo.length,
        redo: !!tab.current.history.redo.length,
      });
  }, []);
  const load = useCallback(
    async (receipts: string[] = []) => {
      const result = await action<LibraryInfo>(pid, "/marks");
      const old = new Map(tab.current.marks.map((m) => [m.id, m]));
      const latest = new Map(result.marks.map((m) => [m.id, m]));
      // Invalidate only history depending on a changed external mark. In
      // particular, never replay an old edit over another window's update.
      const changed = new Set(
        [...old.keys(), ...latest.keys()].filter(
          (id) => old.get(id)?.revision !== latest.get(id)?.revision,
        ),
      );
      for (const key of ["undo", "redo"] as const) {
        tab.current.history[key] = tab.current.history[key].filter(
          (group) => !group.some((e) => changed.has((e.before || e.after)!.id)),
        );
      }
      const added = result.marks.filter(
        (m) => !old.has(m.id) && receipts.includes(m.id) && m.revision === 1,
      );
      if (added.length)
        record(
          tab.current.history,
          added.map((after) => ({ after })),
        );
      tab.current.marks = result.marks;
      if (mounted.current) setInfo(result);
      status();
    },
    [pid, status],
  );
  const refresh = useCallback(
    (ids?: string[]) =>
      enqueue(() => load(ids)).catch((e) => {
        if (mounted.current) notify((e as Error).message);
      }),
    [enqueue, load, notify],
  );
  useEffect(() => {
    if (!ready) return;
    tab.current = tabFor(pid);
    mounted.current = true;
    const channel =
      typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel("whale.marks." + pid);
    changes.current = channel;
    const sync = () => void refresh();
    channel?.addEventListener("message", sync);
    window.addEventListener("focus", sync);
    sync();
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", sync);
      channel?.close();
      changes.current = null;
    };
  }, [ready, pid, refresh]);
  function commit(
    input: Gesture | Direction,
    onError?: (message: string) => void,
  ) {
    const strokes =
      typeof input === "string"
        ? []
        : input.flatMap(({ before, after }) =>
            !before && after?.kind === "ink" ? [after] : [],
          );
    if (strokes.length) setPending((prev) => prev.concat(strokes));
    setWriting((n) => n + 1);
    return enqueue(async () => {
      try {
        const direction = typeof input === "string" ? input : null;
        const group =
          typeof input === "string" ? tab.current.history[input].at(-1) : input;
        if (!group?.length) return false;
        const marks = tab.current.marks;
        const edits = direction
          ? replay(marks, group, direction === "redo")
          : group;
        const payload = edits.map(({ before, after }) => {
          const id = (before || after)!.id;
          const revision = before?.revision ?? 0;
          const actual = marks.find((m) => m.id === id)?.revision ?? 0;
          if (
            actual !== revision &&
            !(before?.kind === "ink" && revision === 0 && actual === 1)
          )
            throw Error("批注已更改，请重新选择");
          return {
            id,
            revision: actual,
            mark: after ? { ...after, revision: actual } : null,
          };
        });
        const saved = await action<Mark[]>(pid, "/marks", "POST", payload);
        const done = edits.map(({ before, after }, i) => ({
          before,
          after: after ? saved[i] : undefined,
        }));
        tab.current.marks = replaceMarks(marks, done);
        if (direction) {
          tab.current.history[direction].pop();
          tab.current.history[direction === "undo" ? "redo" : "undo"].push(
            group,
          );
        } else record(tab.current.history, done);
        if (mounted.current)
          setInfo((prev) => ({ ...prev, marks: tab.current.marks }));
        status();
        changes.current?.postMessage("updated");
        return true;
      } catch (e) {
        if (mounted.current) (onError ?? notify)((e as Error).message);
        try {
          await load();
        } catch {
          /* keep the original write error */
        }
        return false;
      } finally {
        if (mounted.current) {
          setWriting((n) => n - 1);
          if (strokes.length)
            setPending((prev) => prev.filter((m) => !strokes.includes(m)));
        }
      }
    });
  }
  return {
    info,
    pending,
    writing,
    can,
    commit,
    refresh,
    assistantUpdate: (ids: string[]) => {
      changes.current?.postMessage("updated");
      void refresh(ids);
    },
  };
}
