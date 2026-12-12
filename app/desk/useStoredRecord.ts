import { useEffect, useRef, useState } from "react";
import { readLocal, saveLocal } from "./data";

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

  function update(change: (previous: T) => T) {
    function commit() {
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
        notify("浏览器存储已满，" + labels[name] + "暂存于当前窗口。");
      }
      setValue(next);
    }
    if (navigator.locks) void navigator.locks.request(key, commit);
    else commit();
  }
  return [value, update] as const;
}
