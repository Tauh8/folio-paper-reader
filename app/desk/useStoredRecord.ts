import { useEffect, useRef, useState } from "react";
import { readLocal, saveLocal } from "./data";
import { refreshRecord, waitForRecord } from "./workspace";

const labels = { library: "文献状态", roadmaps: "路线图" };

// Read the latest snapshot inside the cross-tab lock. An unsaved snapshot
// stays authoritative in this window until a later write succeeds.
export function useStoredRecord<T extends object>(
  name: keyof typeof labels,
  initial: T,
  ready: boolean,
  notify: (message: string) => void,
) {
  const [value, setValue] = useState<T>(() =>
    ready ? { ...initial, ...readLocal(name, initial) } : initial,
  );
  const pending = useRef<T | null>(null);
  const key = "whale." + name;
  useEffect(() => {
    if (!ready) return;
    function sync(event?: StorageEvent) {
      if (event?.key != null && event.key !== key) return;
      if (!pending.current)
        setValue({ ...initial, ...readLocal(name, initial) });
    }
    window.addEventListener("storage", sync);
    sync();
    return () => window.removeEventListener("storage", sync);
  }, [initial, key, name, ready]);

  function save(change: (previous: T) => T) {
    async function commit() {
      // Hold the Web Lock through the SQLite commit. Storage events alone
      // can arrive after the other window has begun its next edit.
      if (!pending.current) await refreshRecord(name);
      const previous = pending.current ?? {
        ...initial,
        ...readLocal(name, initial),
      };
      const next = change(previous);
      try {
        saveLocal(name, next);
        pending.current = null;
      } catch {
        pending.current = next;
        setValue(next);
        throw Error("浏览器存储已满，" + labels[name] + "暂存于当前窗口。");
      }
      setValue(next);
      await waitForRecord(name);
    }
    return navigator.locks ? navigator.locks.request(key, commit) : commit();
  }
  function update(change: (previous: T) => T) {
    void save(change).catch((error: Error) => notify(error.message));
  }
  return [value, update, save] as const;
}
