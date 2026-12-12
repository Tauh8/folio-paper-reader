"use client";
import { useEffect, useState } from "react";
import { FileSymlink, FolderOpen, Download } from "lucide-react";
import { action, libraryUrl } from "./libraryApi";
import type { LibraryInfo } from "./marks";

export default function FileActions({
  pid,
  known,
  showFolder,
  close,
  notify,
}: {
  pid: string;
  known?: LibraryInfo;
  showFolder: () => void;
  close: () => void;
  notify: (s: string) => void;
}) {
  const [fetched, setInfo] = useState<LibraryInfo>();
  const info = known ?? fetched;
  useEffect(() => {
    if (known) return;
    let mounted = true;
    action<LibraryInfo>(pid, "/marks")
      .then((next) => {
        if (mounted) setInfo(next);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [pid, known]);
  async function desktop(name: string) {
    try {
      await action(pid, "/desktop/" + name, "POST");
      close();
    } catch (e) {
      notify((e as Error).message);
    }
  }
  if (!info) return null;
  return (
    <>
      {info.desktop ? (
        <>
          <button onClick={() => desktop("open")}>
            <FileSymlink />
            打开原文件（网站 PDF）
          </button>
          <button onClick={() => desktop("reveal")}>
            <FolderOpen />
            {info.desktop === "Darwin"
              ? "在访达中显示"
              : info.desktop === "Windows"
                ? "在文件资源管理器中显示"
                : "在文件管理器中显示"}
          </button>
          {info.source && (
            <button onClick={() => desktop("source")}>
              <FileSymlink />
              打开导入来源 PDF
            </button>
          )}
        </>
      ) : (
        <>
          <a href={libraryUrl(pid) + "/file"} target="_blank" rel="noreferrer">
            <FileSymlink />
            打开 PDF
          </a>
          <button onClick={showFolder}>
            <FolderOpen />
            在文献库文件夹中显示
          </button>
        </>
      )}
      <a
        href={libraryUrl(pid) + "/file?download=true"}
        download
        onClick={close}
      >
        <Download />
        下载含批注的 PDF
      </a>
    </>
  );
}
