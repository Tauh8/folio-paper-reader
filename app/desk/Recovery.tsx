"use client";
import { useEffect, useState } from "react";
import { ArchiveRestore, HardDriveDownload, X, Undo2 } from "lucide-react";
import type { LibraryState, Paper } from "./data";
import { Dialog } from "./Dialogs";
import { duplicatePairs, restorePaper, mergePaper } from "./organize";
import { localApi, flush, desktopStore } from "./workspace";

type Info = {
  time: number;
  id: string;
  count: number;
  kind: "manual" | "auto" | "before";
};
type Response = { items: Info[]; error?: string };
export default function Recovery({
  state,
  all,
  update,
  close,
  forget,
}: {
  state: LibraryState;
  all: Paper[];
  update: (fn: (s: LibraryState) => LibraryState) => void;
  close: () => void;
  forget: (id: string) => void;
}) {
  const [tab, setTab] = useState("回收站"),
    [items, setItems] = useState<Info[]>([]),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState("");
  const removed = new Set(state.removed);
  const bin = all.filter((p) => removed.has(p.id));
  const pairs = duplicatePairs(all.filter((p) => !removed.has(p.id)));
  useEffect(() => {
    if (!desktopStore()) return;
    void localApi<Response>("backups", { op: "list" })
      .then((r) => {
        setItems(r.items);
        setError(r.error || "");
      })
      .catch((e) => setError(e.message));
  }, []);
  async function backup(id?: string) {
    setBusy(
      id ? "正在校验并恢复备份，完成后将重新载入…" : "正在创建并校验快照…",
    );
    setError("");
    try {
      await flush();
      const r = await localApi<Response>("backups", {
        op: id ? "restore" : "create",
        confirm: true,
        id,
      });
      if (id) window.location.reload();
      setItems(r.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
      setConfirm("");
    }
  }
  return (
    <Dialog
      title="文献库维护"
      className="studio"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <header>
        <ArchiveRestore />
        <h2>文献库维护</h2>
        <button aria-label="关闭" disabled={!!busy} onClick={close}>
          <X />
        </button>
      </header>
      <nav>
        {["回收站", "重复文献", ...(desktopStore() ? ["本机备份"] : [])].map(
          (x) => (
            <button
              key={x}
              disabled={!!busy}
              aria-pressed={tab === x}
              onClick={() => {
                setTab(x);
                setConfirm("");
              }}
            >
              {x}
            </button>
          ),
        )}
      </nav>
      <section>
        {tab === "回收站" ? (
          <>
            <p>
              已移出的文献保留 PDF、批注、对话与阅读进度。共 {bin.length} 篇
            </p>
            {bin.map((p) => (
              <div key={p.id} className="studio-row">
                <strong>{p.title}</strong>
                <button onClick={() => update((s) => restorePaper(s, p.id))}>
                  <Undo2 />
                  恢复
                </button>
              </div>
            ))}
          </>
        ) : tab === "重复文献" ? (
          <>
            <p>
              发现 {pairs.length}{" "}
              组候选。合并将补全第一篇缺失的书目信息并保留星标。另一份 PDF
              和它的批注会留在回收站。
            </p>
            {pairs.slice(0, 100).map(({ keep, extra, match }) => (
              <div className="studio-row" key={extra.id}>
                <div>
                  <small>{match} 相同</small>
                  <strong>{keep.title}</strong>
                  <small>
                    {keep.folder} · {keep.pages} 页
                  </small>
                  <strong>{extra.title}</strong>
                  <small>
                    {extra.folder} · {extra.pages} 页
                  </small>
                </div>
                <button
                  onClick={() => {
                    update((s) => mergePaper(s, keep, extra));
                    forget(extra.id);
                  }}
                >
                  合并
                </button>
              </div>
            ))}
          </>
        ) : (
          <>
            <div className="studio-row">
              <p>
                启动时检查，每隔至少 24 小时自动备份，保留最近 3
                份。包含目录、PDF、批注、笔记和工作区，模型密钥独立保存。
              </p>
              <button disabled={!!busy} onClick={() => void backup()}>
                <HardDriveDownload />
                立即备份
              </button>
            </div>
            {busy && <p role="status">{busy}</p>}
            {error && <p role="alert">{error}</p>}
            {items.map((item) => (
              <div key={item.id} className="studio-row">
                <div>
                  <strong>{new Date(item.time * 1000).toLocaleString()}</strong>
                  <small>
                    {
                      {
                        auto: "自动备份",
                        manual: "手动备份",
                        before: "恢复前备份",
                      }[item.kind]
                    }{" "}
                    · {item.count} 个文件
                  </small>
                  {confirm === item.id && (
                    <p>
                      会覆盖当前目录、同名文件和工作区。恢复前自动备份当前版本。请先关闭其他窗口。
                    </p>
                  )}
                </div>
                {confirm === item.id ? (
                  <>
                    <button disabled={!!busy} onClick={() => setConfirm("")}>
                      取消
                    </button>
                    <button
                      disabled={!!busy}
                      className="primary"
                      onClick={() => void backup(item.id)}
                    >
                      确认恢复
                    </button>
                  </>
                ) : (
                  <button disabled={!!busy} onClick={() => setConfirm(item.id)}>
                    恢复
                  </button>
                )}
              </div>
            ))}
          </>
        )}
      </section>
    </Dialog>
  );
}
