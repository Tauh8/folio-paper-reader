"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  X,
  UploadCloud,
  FileText,
  LoaderCircle,
  ShieldCheck,
  Check,
  Zap,
} from "lucide-react";
import { defaultSource, type Source } from "./data";
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          const b = ref.current!.getBoundingClientRect();
          if (
            e.clientX < b.left ||
            e.clientX > b.right ||
            e.clientY < b.top ||
            e.clientY > b.bottom
          )
            onClose();
        }
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button aria-label="关闭" className="icon-btn" onClick={onClose}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function SourceDialog({
  source,
  onSave,
  close,
}: {
  source: Source;
  onSave: (s: Source) => void;
  close: () => void;
}) {
  const [kind, setKind] = useState(source.kind),
    [base, setBase] = useState(source.kind === "custom" ? source.base : ""),
    [model, setModel] = useState(source.kind === "custom" ? source.model : ""),
    [key, setKey] = useState(""),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/reader/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          base: base.trim(),
          model: model.trim(),
          key,
        }),
      });
      const v = (await r.json()) as Source & { error?: string };
      if (!r.ok) throw Error(v.error);
      onSave(v);
      close();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const retained = source.kind === "custom" && source.base === base.trim();
  return (
    <Modal title="翻译源设置" onClose={close}>
      <form onSubmit={save} className="dialog-body">
        <div className="source-options">
          <button
            type="button"
            className={kind === "deepseek" ? "chosen" : ""}
            onClick={() => setKind("deepseek")}
          >
            <Zap />
            DeepSeek 官方
          </button>
          <button
            type="button"
            className={kind === "custom" ? "chosen" : ""}
            onClick={() => setKind("custom")}
          >
            自定义接口
          </button>
        </div>
        {kind === "deepseek" ? (
          <div className="engine-info">
            <span className="engine-logo">
              <Zap />
            </span>
            <div>
              <strong>DeepSeek V4.1 Flash</strong>
              <p>{defaultSource.model} · 深度思考已关闭</p>
            </div>
            <Check className="green" />
          </div>
        ) : (
          <>
            <label>
              接口地址
              <input
                required
                type="url"
                value={base}
                onChange={(e) => setBase(e.target.value)}
                placeholder="https://example.com/v1"
              />
            </label>
            <p className="help">
              支持 OpenAI 兼容的 Chat Completions 流式接口。
            </p>
            <label>
              模型名称
              <input
                required
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="输入服务商提供的模型 ID"
              />
            </label>
            <label>
              API Key
              <input
                type="password"
                autoComplete="new-password"
                required={!retained}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={
                  retained ? "已保存，留空可继续使用" : "输入该服务商的 API Key"
                }
              />
            </label>
          </>
        )}
        <p className="safe-note">
          <ShieldCheck size={16} />
          划词翻译和智能问答共用此翻译源。
        </p>
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="quiet-btn" onClick={close}>
            取消
          </button>
          <button disabled={busy} className="primary">
            {busy ? "保存中…" : "保存设置"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function ImportDialog({
  folders,
  initial,
  close,
  onImport,
}: {
  folders: string[];
  initial: string;
  close: () => void;
  onImport: (
    files: File[],
    folder: string,
  ) => Promise<{ file: File; reason: string }[]>;
}) {
  const [folder, setFolder] = useState(initial),
    [files, setFiles] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [drag, setDrag] = useState(false),
    [err, setErr] = useState(""),
    input = useRef<HTMLInputElement>(null);
  function add(list: File[]) {
    const pdf = list.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    setErr(pdf.length !== list.length ? "仅支持 PDF 文件。" : "");
    setFiles((old) => [
      ...old,
      ...pdf.filter(
        (f) => !old.some((g) => g.name === f.name && g.size === f.size),
      ),
    ]);
  }
  return (
    <Modal
      title="导入文献"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="dialog-body">
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept="application/pdf,.pdf"
          onChange={(e) => {
            add(Array.from(e.target.files || []));
            e.target.value = "";
          }}
        />
        <button
          className={"dropzone " + (drag ? "over" : "")}
          disabled={busy}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            if (busy) return;
            add(Array.from(e.dataTransfer.files));
          }}
        >
          <UploadCloud size={32} />
          <strong>选择或拖入 PDF 文件</strong>
          <small>支持批量导入 PDF</small>
        </button>
        {files.length > 0 && (
          <ul className="file-list">
            {files.map((f, i) => (
              <li key={f.name + i}>
                <FileText size={16} />
                <span>{f.name}</span>
                <button
                  disabled={busy}
                  className="icon-btn"
                  aria-label={"移除 " + f.name}
                  onClick={() => setFiles(files.filter((_, j) => i !== j))}
                >
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label>
          保存到
          <select
            disabled={busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          >
            <option value="">未分类</option>
            {folders.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        <div className="dialog-actions">
          <button className="quiet-btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={!files.length || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const failed = await onImport(files, folder);
                if (failed.length) {
                  setFiles(failed.map((f) => f.file));
                  setErr(
                    failed
                      .map((f) => f.file.name + " · " + f.reason)
                      .join("；"),
                  );
                } else close();
              } catch {
                setErr("导入失败，请检查浏览器存储空间。");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? (
              <>
                <LoaderCircle className="spin" />
                正在解析…
              </>
            ) : (
              "导入" + (files.length ? " " + files.length + " 篇" : "")
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
