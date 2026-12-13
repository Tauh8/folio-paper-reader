"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X, UploadCloud, FileText, LoaderCircle } from "lucide-react";
export function Dialog({
  title,
  className,
  onClose,
  children,
}: {
  title: string;
  className: string;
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
      className={className}
      aria-label={title}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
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
      {children}
    </dialog>
  );
}
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog title={title} className="modal" onClose={onClose}>
      <div className="modal-head">
        <h2>{title}</h2>
        <button aria-label="关闭" className="icon-btn" onClick={onClose}>
          <X />
        </button>
      </div>
      {children}
    </Dialog>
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
