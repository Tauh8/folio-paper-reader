type Workspace = {
  values: Record<string, unknown>;
  revisions: Record<string, number>;
  epoch: string;
};
let store: Workspace | undefined;
let queue = Promise.resolve();
const pending = new Map<string, unknown>();
const failed = new Map<string, string>();
const journal = "folio.pending.";

export async function localApi<T>(
  path: string,
  value: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/library/" + path, {
    method: "POST",
    headers: { "X-Reader-Action": "1", "Content-Type": "application/json" },
    body: JSON.stringify(value),
    cache: "no-store",
    signal,
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw Error(data.error || "文献服务未能完成操作");
  return data;
}
export function desktopStore() {
  return !!store;
}
export async function bootstrap() {
  const seed: Record<string, unknown> = {};
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith("whale.")) continue;
    try {
      seed[key.slice(6)] = JSON.parse(localStorage.getItem(key)!);
    } catch {
      /* Preserve unreadable legacy records in place. */
    }
  }
  store = await localApi<Workspace>("workspace", { op: "open", seed });
  const state = store;
  // A secondary window can open during a live write. Only the primary
  // window is responsible for recovering interrupted writes at startup.
  for (const k of isSecondaryWindow() ? [] : Object.keys(localStorage)) {
    if (!k.startsWith(journal)) continue;
    const name = k.slice(journal.length);
    const item = JSON.parse(localStorage.getItem(k)!);
    if (item?.epoch !== state.epoch) continue;
    if (item.rev === (state.revisions[name] || 0)) write(name, item.value);
    else if (JSON.stringify(item.value) === JSON.stringify(state.values[name]))
      localStorage.removeItem(k);
    else failed.set(name, "另一窗口已更新内容，未提交的副本已保留在本机");
  }
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith("folio.saved.") || !event.newValue) return;
    const name = event.key.slice(12);
    const update = JSON.parse(event.newValue);
    if (
      update.epoch !== state.epoch ||
      pending.has(name) ||
      update.rev <= (state.revisions[name] || 0)
    )
      return;
    state.values[name] = update.value;
    state.revisions[name] = update.rev;
    window.dispatchEvent(new StorageEvent("storage", { key: "whale." + name }));
  });
}
// Child windows have their own tab strip and reader layout. sessionStorage
// survives a reload without creating permanent per-window workspace records.
export function isSecondaryWindow() {
  return (
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("window") === "secondary"
  );
}
function windowKey(name: string) {
  return (
    (name === "open-tabs" ||
      name.startsWith("tab.") ||
      name.startsWith("mode.")) &&
    isSecondaryWindow()
  );
}

export async function refreshRecord(key: string) {
  const state = store;
  if (!state || pending.has(key)) return;
  const result = await localApi<{ rev: number; value?: unknown }>("workspace", {
    op: "read",
    key,
    epoch: state.epoch,
    rev: state.revisions[key] || 0,
  });
  if (result.rev > (state.revisions[key] || 0) && !pending.has(key)) {
    state.values[key] = result.value;
    state.revisions[key] = result.rev;
  }
}

export async function waitForRecord(key: string) {
  await queue;
  if (failed.has(key)) throw Error(failed.get(key));
}

export function read<T>(name: string, initial: T): T {
  if (windowKey(name)) {
    try {
      return (
        JSON.parse(sessionStorage.getItem("folio." + name) ?? "null") ?? initial
      );
    } catch {
      return initial;
    }
  }
  if (store) return (store.values[name] as T) ?? initial;
  try {
    return (
      JSON.parse(localStorage.getItem("whale." + name) || "null") ?? initial
    );
  } catch {
    return initial;
  }
}
export function issue() {
  return [...failed.values()][0] || "";
}
export async function flush() {
  await queue;
  if (issue()) throw Error(issue());
}
function persist(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* The SQL store does not depend on WebKit quota. */
  }
}
export function write(key: string, value: unknown) {
  if (windowKey(key)) {
    sessionStorage.setItem("folio." + key, JSON.stringify(value));
    return;
  }
  const state = store;
  if (!state) {
    localStorage.setItem("whale." + key, JSON.stringify(value));
    return;
  }
  if (
    !failed.has(key) &&
    JSON.stringify(state.values[key]) === JSON.stringify(value)
  )
    return;
  state.values[key] = value;
  const epoch = state.epoch;
  persist(journal + key, { value, epoch, rev: state.revisions[key] || 0 });
  pending.set(key, value);
  queue = queue.then(async () => {
    if (pending.get(key) !== value) return;
    try {
      const { rev } = await localApi<{ rev: number }>("workspace", {
        op: "save",
        key,
        value,
        epoch,
        rev: state.revisions[key] || 0,
      });
      state.revisions[key] = rev;
      failed.delete(key);
      if (pending.get(key) === value) {
        pending.delete(key);
        localStorage.removeItem(journal + key);
      } else persist(journal + key, { value: pending.get(key), epoch, rev });
      persist("folio.saved." + key, { rev, epoch, value });
      localStorage.removeItem("folio.saved." + key);
    } catch (e) {
      failed.set(key, e instanceof Error ? e.message : "工作区尚未保存");
    }
    window.dispatchEvent(new Event("folio-storage"));
  });
}
