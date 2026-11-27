import seeds from "./papers.json";
import type {
  PDFDocumentProxy,
  PDFPageProxy,
  TextItem,
} from "pdfjs-dist/types/src/display/api";
export type Outline = { title: string; page: number; level: number };
export type Paper = {
  id: string;
  title: string;
  authors: string;
  venue: string;
  year: number;
  pages: number;
  sourceUrl: string;
  pdfUrl: string;
  folder: string;
  outline: Outline[];
  license?: string;
  licenseUrl?: string;
};
export const samples: Paper[] = seeds;
export const defaultFolders = ["自然语言处理", "计算机视觉", "机器学习"];
export type State = {
  added: Paper[];
  removed: string[];
  folders: string[];
  moved: Record<string, string>;
  stars: string[];
  visits: Record<string, { page: number; time: number }>;
};
export const blank: State = {
  added: [],
  removed: [],
  folders: defaultFolders,
  moved: {},
  stars: [],
  visits: {},
};
export type Source = {
  kind: "deepseek" | "custom";
  base: string;
  model: string;
  configured: boolean;
};
export const defaultSource: Source = {
  kind: "deepseek",
  base: "https://api.deepseek.com",
  model: "deepseek-flash",
  configured: false,
};
export const engineName = (s: Source) =>
  s.kind === "deepseek" ? "DeepSeek V4.1 Flash" : s.model;
export const authorLabel = (p: Paper) =>
  p.authors.includes(",")
    ? p.authors.split(",")[0] + " 等"
    : p.authors || "作者未注明";
export function readLocal<T>(name: string, initial: T): T {
  try {
    return (
      JSON.parse(localStorage.getItem("whale." + name) || "null") ?? initial
    );
  } catch {
    return initial;
  }
}
export function saveLocal(name: string, value: unknown) {
  localStorage.setItem("whale." + name, JSON.stringify(value));
}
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
export async function fileSave(id: string, blob: Blob) {
  const d = await database();
  return new Promise<void>((res, rej) => {
    const tx = d.transaction("files", "readwrite");
    tx.objectStore("files").put(blob, id);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
}
export async function fileRemove(id: string) {
  const d = await database();
  return new Promise<void>((res, rej) => {
    const tx = d.transaction("files", "readwrite");
    tx.objectStore("files").delete(id);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
export async function pdfLib() {
  const lib = await import("pdfjs-dist");
  lib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  return lib;
}
export async function parsePdf(blob: Blob) {
  const lib = await pdfLib();
  return lib.getDocument({
    data: await blob.arrayBuffer(),
    isEvalSupported: false,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
  }).promise;
}
export async function openPdf(p: Paper, signal: AbortSignal) {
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
      r = await fetch("/api/papers/" + p.id, { signal });
    }
    if (!r.ok) throw new Error("原文下载失败，请检查网络后重试。");
    b = await r.blob();
    if (!signal.aborted) await fileSave(p.id, b).catch(() => {});
  }
  return parsePdf(b);
}
export async function loadOutline(doc: PDFDocumentProxy): Promise<Outline[]> {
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
export type Placed = {
  item: TextItem;
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  col: number;
  line: number;
  prefix: string;
};
export async function pageLayout(page: PDFPageProxy, smart = true) {
  const content = await page.getTextContent();
  const v = page.getViewport({ scale: 1 });
  const entries: Placed[] = content.items
    .filter((a): a is TextItem => "str" in a)
    .map((item, index) => {
      const [x, y] = v.convertToViewportPoint(
        item.transform[4],
        item.transform[5],
      );
      return {
        item,
        index,
        x,
        y,
        w: item.width,
        h: item.height || 10,
        col: 0,
        line: 0,
        prefix: "",
      };
    })
    .filter((a) => a.item.str.trim());
  const rows: Placed[][] = [];
  for (const a of [...entries].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let row = rows[rows.length - 1];
    if (
      !row ||
      Math.abs(row[0].y - a.y) > Math.max(2, Math.min(row[0].h, a.h) * 0.35)
    ) {
      row = [];
      rows.push(row);
    }
    row.push(a);
  }
  rows.forEach((row) => row.sort((a, b) => a.x - b.x));
  let split = 0,
    best = 0;
  if (smart) {
    for (let k = 38; k <= 62; k++) {
      const x = (v.width * k) / 100;
      let pair = 0,
        cut = 0;
      const band = v.width * 0.009;
      for (const row of rows) {
        const crossing = row.some(
          (a) => a.x < x - band && a.x + a.w > x + band,
        );
        if (crossing) {
          cut++;
          continue;
        }
        if (
          row.some((a) => a.x + a.w <= x + band) &&
          row.some((a) => a.x >= x - band)
        )
          pair++;
      }
      const score = pair - cut * 0.65 - Math.abs(k - 50) * 0.1;
      if (
        pair >= 3 &&
        score > best &&
        score >= Math.max(2, rows.length * 0.09)
      ) {
        best = score;
        split = x;
      }
    }
  }
  const order: Placed[] = [];
  let right: Placed[] = [];
  rows.forEach((row, i) => {
    const wide =
      split &&
      row.some(
        (a) =>
          a.x < split - v.width * 0.009 && a.x + a.w > split + v.width * 0.009,
      );
    if (wide) {
      order.push(...right);
      right = [];
    }
    row.forEach((a) => {
      a.line = i;
      a.col = split && !wide ? (a.x + a.w * 0.5 < split ? 1 : 2) : 0;
      if (a.col === 2) right.push(a);
      else order.push(a);
    });
  });
  order.push(...right);
  let prev: Placed | undefined;
  for (const a of order) {
    if (prev) {
      a.prefix =
        a.line !== prev.line || a.col !== prev.col
          ? "\n"
          : a.x - prev.x - prev.w > Math.max(0.8, a.h * 0.08)
            ? " "
            : "";
    }
    prev = a;
  }
  return { content, order, columns: !!split };
}
export function cleanText(s: string) {
  return s
    .replace(/\u00ad/g, "")
    .replace(/([A-Za-z]{2,})-\s*\n\s*([a-z])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}
export async function pageText(doc: PDFDocumentProxy, n: number) {
  const { order } = await pageLayout(await doc.getPage(n));
  return cleanText(order.map((a) => a.prefix + a.item.str).join(""));
}
export async function streamAI(
  action: "translate" | "ask",
  payload: object,
  signal: AbortSignal,
  update: (s: string) => void,
) {
  const r = await fetch("/api/reader/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!r.ok)
    throw new Error(
      ((await r.json().catch(() => ({}))) as { error?: string }).error ||
        "请求失败，请重试。",
    );
  if (!r.body) throw new Error("翻译源没有返回内容。");
  const reader = r.body.getReader(),
    dec = new TextDecoder();
  let buffer = "",
    out = "",
    done = false;
  function line(s: string) {
    if (!s.startsWith("data:")) return;
    const raw = s.slice(5).trim();
    if (!raw) return;
    if (raw === "[DONE]") {
      done = true;
      return;
    }
    const obj = JSON.parse(raw);
    if (obj.error) throw new Error("翻译源中断了响应，请重试。");
    const choice = obj.choices?.[0];
    if (choice?.delta?.content) {
      out += choice.delta.content;
      update(out);
    }
    if (choice?.finish_reason) done = true;
  }
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += dec.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      lines.forEach(line);
    }
    line(buffer + dec.decode());
  } finally {
    reader.releaseLock();
  }
  if (!done || !out.trim()) throw new Error("响应未完整返回，请重试。");
  return out;
}
