"use client";
import { useEffect, useState } from "react";
import {
  ChevronRight,
  Download,
  ExternalLink,
  FileSearch,
  FolderOpen,
  LibraryBig,
} from "lucide-react";
import { action, libraryUrl } from "./libraryApi";
import type { LibraryInfo } from "./marks";
import Popover from "./Popover";

type FileProps = { pid: string; notify: (s: string) => void };

export function FileLocation({
  pid,
  folder,
  showFolder,
  notify,
}: FileProps & { folder: string; showFolder: () => void }) {
  return (
    <Popover
      label="文件位置"
      caption="位置"
      trigger={<FolderOpen />}
      className="file-location"
    >
      <button
        className="library-location"
        onClick={showFolder}
        aria-label="在文献库中显示"
        title={folder || "未分类"}
      >
        <LibraryBig />
        <span>
          在文献库中显示<small>{folder || "未分类"}</small>
        </span>
        <ChevronRight />
      </button>
      <FileActions pid={pid} notify={notify} />
    </Popover>
  );
}

type FileLocationInfo = Pick<LibraryInfo, "desktop" | "source">;

export default function FileActions({
  pid,
  close,
  notify,
}: FileProps & { close?: () => void }) {
  const [info, setInfo] = useState<FileLocationInfo | null>();
  useEffect(() => {
    let mounted = true;
    action<FileLocationInfo>(pid, "/location")
      .then((next) => {
        if (mounted) setInfo(next);
      })
      .catch(() => {
        if (mounted) setInfo(null);
      });
    return () => {
      mounted = false;
    };
  }, [pid]);
  async function desktop(name: "open" | "source" | "reveal") {
    try {
      await action(pid, "/desktop/" + name, "POST");
      close?.();
    } catch (e) {
      notify((e as Error).message);
    }
  }
  if (!info)
    return close ? null : (
      <small role="status">
        {info === null ? "暂时无法访问库内 PDF" : "正在查找 PDF…"}
      </small>
    );
  const file = libraryUrl(pid) + "/file";
  return (
    <>
      {info.desktop ? (
        <>
          <button onClick={() => desktop("reveal")}>
            <FileSearch />
            {info.desktop === "Darwin"
              ? "在访达中显示"
              : info.desktop === "Windows"
                ? "在文件资源管理器中显示"
                : "在文件管理器中显示"}
          </button>
          <button
            aria-label="用默认应用打开"
            onClick={() => desktop("open")}
            title="打开当前 PDF，包含已保存的批注"
          >
            <ExternalLink />
            用默认应用打开
          </button>
        </>
      ) : (
        <a href={file} target="_blank" rel="noreferrer" onClick={close}>
          <ExternalLink />
          在新标签页打开 PDF
        </a>
      )}
      <a
        href={file + "?download=true"}
        download
        onClick={close}
        aria-label={info.desktop ? "另存为 PDF" : "下载当前 PDF"}
        title="导出当前 PDF，保留已保存的批注"
      >
        <Download />
        {info.desktop ? "另存为 PDF…" : "下载当前 PDF"}
      </a>
      {info.desktop && info.source && (
        <details className="import-source">
          <summary>
            <ChevronRight />
            导入源文件
          </summary>
          <small>Folio 的批注只保存在文献库中。</small>
          <button onClick={() => desktop("source")}>
            <ExternalLink />
            打开源文件
          </button>
        </details>
      )}
    </>
  );
}
