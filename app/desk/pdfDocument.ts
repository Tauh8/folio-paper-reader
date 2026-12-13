import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { desktopStore } from "./workspace.ts";
import type { Outline, Paper } from "./data";
import { libraryUrl, uploadPdf } from "./libraryApi.ts";

let db: Promise<IDBDatabase> | undefined;
async function database() {
  if (!db)
    db = new Promise((resolve, reject) => {
      const r = indexedDB.open("whale-papers-v1", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("files");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => {
        db = undefined;
        reject(r.error);
      };
    });
  return db;
}
export async function fileGet(id: string): Promise<Blob | undefined> {
  const d = await database();
  return new Promise((res, rej) => {
    const r = d.transaction("files").objectStore("files").get(id);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function updateFile(id: string, blob?: Blob) {
  const d = await database();
  return new Promise<void>((res, rej) => {
    const tx = d.transaction("files", "readwrite");
    const files = tx.objectStore("files");
    if (blob) files.put(blob, id);
    else files.delete(id);
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
}
export const fileRemove = (id: string) => updateFile(id);
export async function pdfLib() {
  const lib = await import("pdfjs-dist");
  lib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  return lib;
}
const pdfOptions = {
  isEvalSupported: false,
  fontExtraProperties: true,
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
};
// PDF.js 5.4 checks getPage synchronously against a shared PagesMapper, even
// for cached pages. Opening a shorter document or closing another viewer can
// therefore invalidate this one. Scope only that check, never the async work.
// Folio does not edit page order. Leave explicit PDF.js edit mappings alone.
export function documentPages(
  doc: PDFDocumentProxy,
  mapper: import("pdfjs-dist").PagesMapper,
) {
  const scoped: PDFDocumentProxy = Object.create(doc);
  scoped.getPage = (n) => {
    const previous = mapper.pagesNumber;
    if (previous === doc.numPages || mapper.hasBeenAltered())
      return doc.getPage(n);
    try {
      mapper.pagesNumber = doc.numPages;
      return doc.getPage(n);
    } finally {
      mapper.pagesNumber = previous;
    }
  };
  return scoped;
}

export async function loadPdf(
  source: Blob | string,
  options: { disableStream?: boolean; disableAutoFetch?: boolean } = {},
) {
  const pdf = await pdfLib();
  const task = pdf.getDocument({
    ...pdfOptions,
    rangeChunkSize: 512 * 1024,
    ...options,
    ...(typeof source === "string"
      ? { url: source }
      : { data: await source.arrayBuffer() }),
  });
  return {
    promise: task.promise.then((doc) =>
      documentPages(doc, pdf.PagesMapper.instance),
    ),
    destroy: () => task.destroy(),
  };
}

export async function parsePdf(blob: Blob) {
  return (await loadPdf(blob)).promise;
}

export async function openPdf(
  p: Pick<Paper, "id" | "pdfUrl">,
  signal: AbortSignal,
) {
  const fileUrl = libraryUrl(p.id);
  const copy = await fetch(fileUrl + "/file", { signal, cache: "no-store" });
  if (
    copy.ok &&
    copy.headers.get("content-type")?.includes("application/pdf")
  ) {
    if (
      desktopStore() &&
      Number(copy.headers.get("content-length")) > 32 * 1024 * 1024 &&
      copy.headers.get("accept-ranges") === "bytes"
    ) {
      await copy.body?.cancel();
      const task = await loadPdf(fileUrl + "/file", {
        disableStream: true,
        disableAutoFetch: true,
      });
      const stop = () => void task.destroy();
      if (signal.aborted) stop();
      signal.addEventListener("abort", stop, { once: true });
      try {
        return await task.promise;
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }
    return parsePdf(await copy.blob());
  }
  let b = await fileGet(p.id);
  if (!b) {
    if (!p.pdfUrl) throw new Error("此浏览器中找不到该文件，请重新导入 PDF。");
    let r: Response;
    try {
      r = await fetch(p.pdfUrl, { signal });
      if (!r.ok) throw new Error();
    } catch (e) {
      if (signal.aborted || !p.pdfUrl.startsWith("https://arxiv.org/pdf/"))
        throw e;
      r = await fetch("/api/papers/" + encodeURIComponent(p.id), { signal });
    }
    if (!r.ok) throw new Error("原文下载失败，请检查网络后重试。");
    b = await r.blob();
    if (!signal.aborted) await updateFile(p.id, b).catch(() => {});
  }
  if (copy.status === 404) {
    const r = await uploadPdf(p.id, b, signal);
    if (!r.ok) throw Error("无法将 PDF 存入网站文献库");
  }
  return parsePdf(b);
}
async function loadOutline(doc: PDFDocumentProxy): Promise<Outline[]> {
  const root = await doc.getOutline();
  if (!root) return [];
  const result: Outline[] = [];
  async function walk(list: typeof root, level: number) {
    if (!list) return;
    for (const item of list) {
      try {
        const dest =
          typeof item.dest === "string"
            ? await doc.getDestination(item.dest)
            : item.dest;
        if (dest) {
          const page =
            typeof dest[0] === "number"
              ? dest[0] + 1
              : (await doc.getPageIndex(dest[0])) + 1;
          result.push({ title: item.title, page, level });
        }
      } catch {}
      await walk(item.items, level + 1);
    }
  }
  await walk(root, 1);
  return result;
}

// Import sequentially so large PDFs never compete for a parser or keep
// multiple decoded documents alive. A failed file must not drop earlier ones.
export async function importPdfs(
  files: File[],
  folder: string,
  requireLibrary: boolean,
) {
  const items: Paper[] = [],
    failed: { file: File; reason: string }[] = [];
  const duplicates: Paper[] = [];
  for (const f of files) {
    let d;
    try {
      if (f.size > 256 * 1024 ** 2) throw Error("文件超过 256 MB");
      d = await parsePdf(f);
      const metadata = await d.getMetadata().catch(() => null);
      const info = metadata?.info as
        { Title?: string; Author?: string } | undefined;
      const id = crypto.randomUUID(),
        outline = await loadOutline(d).catch(() => []);
      const p = {
        id,
        title: info?.Title?.trim() || f.name.replace(/\.pdf$/i, ""),
        authors: info?.Author?.trim() || "",
        pages: d.numPages,
        year: 0,
        venue: "",
        sourceUrl: "",
        pdfUrl: "",
        folder,
        outline,
      };

      if (requireLibrary && desktopStore()) {
        const fields = new URLSearchParams({
          register: "1",
          folder,
          stem: f.name.replace(/\.pdf$/i, ""),
        });
        const response = await fetch(libraryUrl(id) + "/import?" + fields, {
          method: "POST",
          headers: {
            "Content-Type": "application/pdf",
            "X-Reader-Action": "1",
          },
          body: f,
        });
        const result = (await response.json()) as {
          error?: string;
          duplicate: boolean;
          paper: Paper;
        };
        if (!response.ok) throw Error(result.error || "未能保存 PDF");
        if (result.duplicate) duplicates.push(result.paper);
        else items.push({ ...result.paper, outline });
        continue;
      }
      const copied = await uploadPdf(id, f);
      if (!copied.ok) {
        if (requireLibrary || ![404, 503].includes(copied.status))
          throw Error("未能保存到网站文献库，请稍后重试");
        await updateFile(id, f);
      }
      items.push(p);
    } catch (e) {
      const reason = e instanceof Error ? e : new Error();
      failed.push({
        file: f,
        reason:
          reason.name === "PasswordException"
            ? "文件已加密，请先解锁"
            : reason.name === "InvalidPDFException"
              ? "文件损坏或格式无效"
              : reason.message || "导入失败",
      });
    } finally {
      await d?.destroy().catch(() => {});
    }
  }
  return { items, failed, duplicates };
}
