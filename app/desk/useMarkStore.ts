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
  const current = useRef<Mark[]>([]);
  const history = useRef(newHistory());
  const [can, setCan] = useState({ undo: false, redo: false });
  const [pending, setPending] = useState<Mark[]>([]);
  const [writing, setWriting] = useState(0);
  const changes = useRef<BroadcastChannel | null>(null);
  const queue = useRef(Promise.resolve());
  const mounted = useRef(false);
  // Reads share the write queue: a slow focus refresh must never roll back a
  // more recent local update or discard newly delivered assistant notes.
  const enqueue = useCallback(<T>(task: () => Promise<T>) => {
    const job = queue.current.then(task);
    queue.current = job.then(
      () => {},
      () => {},
    );
    return job;
  }, []);
  const status = useCallback(() => {
    if (mounted.current)
      setCan({
        undo: !!history.current.undo.length,
        redo: !!history.current.redo.length,
      });
  }, []);
  const load = useCallback(
    async (receipts: string[] = []) => {
      const result = await action<LibraryInfo>(pid, "/marks");
      const old = new Map(current.current.map((m) => [m.id, m]));
      const latest = new Map(result.marks.map((m) => [m.id, m]));
      // Invalidate only history depending on a changed external mark. In
      // particular, never replay an old edit over another window's update.
      const changed = new Set(
        [...old.keys(), ...latest.keys()].filter(
          (id) => old.get(id)?.revision !== latest.get(id)?.revision,
        ),
      );
      for (const key of ["undo", "redo"] as const) {
        history.current[key] = history.current[key].filter(
          (group) => !group.some((e) => changed.has((e.before || e.after)!.id)),
        );
      }
      const added = result.marks.filter(
        (m) => !old.has(m.id) && receipts.includes(m.id) && m.revision === 1,
      );
      if (added.length)
        record(
          history.current,
          added.map((after) => ({ after })),
        );
      current.current = result.marks;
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
          typeof input === "string" ? history.current[input].at(-1) : input;
        if (!group?.length) return false;
        const marks = current.current;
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
        current.current = replaceMarks(marks, done);
        if (direction) {
          history.current[direction].pop();
          history.current[direction === "undo" ? "redo" : "undo"].push(group);
        } else record(history.current, done);
        if (mounted.current)
          setInfo((prev) => ({ ...prev, marks: current.current }));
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
