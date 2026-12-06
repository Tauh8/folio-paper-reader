import { readSubsetText } from "./pdfText";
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
  availability?: "local" | "reference";
  proceedingsUrl?: string;
  folder: string;
  outline: Outline[];
  translatedTitle?: string;
  abstract?: string;
  doi?: string;
  kind?: string;
  license?: string;
  licenseUrl?: string;
};
export type Catalog = { papers: Paper[]; folders: string[] };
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
export const pdfOptions = {
  isEvalSupported: false,
  fontExtraProperties: true,
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  wasmUrl: "/pdfjs/wasm/",
};
export async function parsePdf(blob: Blob) {
  const lib = await pdfLib();
  return lib.getDocument({ ...pdfOptions, data: await blob.arrayBuffer() })
    .promise;
}
export async function openPdf(
  p: Pick<Paper, "id" | "pdfUrl">,
  signal: AbortSignal,
) {
  const fileUrl = "/api/library/papers/" + encodeURIComponent(p.id);
  const copy = await fetch(fileUrl + "/file", { signal, cache: "no-store" });
  if (copy.ok && copy.headers.get("content-type")?.includes("application/pdf"))
    return parsePdf(await copy.blob());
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
  if (copy.status === 404) {
    const r = await fetch(fileUrl + "/import", {
      method: "POST",
      headers: { "X-Reader-Action": "1", "Content-Type": "application/pdf" },
      body: b,
      signal,
    });
    if (!r.ok) throw Error("无法将 PDF 存入网站文献库");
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
function findGutter(rows: Placed[][], width: number) {
  const lines = rows.map((row) => {
    const runs: { left: number; right: number }[] = [];
    for (const span of row) {
      const last = runs[runs.length - 1];
      if (last && span.x - last.right < Math.max(3, span.h * 0.65)) {
        last.right = Math.max(last.right, span.x + span.w);
      } else {
        runs.push({ left: span.x, right: span.x + span.w });
      }
    }
    return { y: row[0].y, runs };
  });
  let split = 0,
    best = 0;
  const margin = width * 0.007;
  for (let k = 38; k <= 62; k++) {
    const x = (width * k) / 100;
    const left: number[] = [],
      right: number[] = [];
    let crossing = 0;
    for (const line of lines) {
      if (line.runs.some((r) => r.left < x - margin && r.right > x + margin)) {
        crossing++;
        continue;
      }
      // Long lines ending or starting beside the gutter are stronger evidence
      // of body columns than short numbers scattered across a plot or table.
      const substantial = line.runs.filter(
        (r) => r.right - r.left >= width * 0.17,
      );
      if (
        substantial.some(
          (r) => r.right <= x + margin && r.right >= x - width * 0.13,
        )
      )
        left.push(line.y);
      if (
        substantial.some(
          (r) => r.left >= x - margin && r.left <= x + width * 0.13,
        )
      )
        right.push(line.y);
    }
    if (left.length < 3 || right.length < 3) continue;
    const overlap =
      Math.min(left[left.length - 1], right[right.length - 1]) -
      Math.max(left[0], right[0]);
    if (overlap < width * 0.04) continue;
    const score =
      Math.min(left.length, right.length) -
      crossing * 0.85 -
      Math.abs(k - 50) * 0.12;
    if (score > best && score >= 2) {
      best = score;
      split = x;
    }
  }
  if (!split) return 0;

  // The scan tolerates imprecise PDF advances. Its best sample can therefore
  // lie inside a short glyph at the start of the other column. Centre the
  // separator between the recurring edges of long lines before ordering runs.
  const leftEnds: number[] = [],
    rightStarts: number[] = [];
  for (const { runs } of lines) {
    for (const { left, right } of runs) {
      if (right - left < width * 0.17) continue;
      if (Math.abs(right - split) < width * 0.13) leftEnds.push(right);
      if (Math.abs(left - split) < width * 0.13) rightStarts.push(left);
    }
  }
  if (leftEnds.length < 3 || rightStarts.length < 3) return split;
  // Short paragraph endings and first-line indents sit inside the text block.
  leftEnds.sort((a, b) => a - b);
  rightStarts.sort((a, b) => a - b);
  const left = leftEnds[Math.floor((leftEnds.length - 1) * 0.75)];
  const right = rightStarts[Math.floor((rightStarts.length - 1) * 0.25)];
  return left < right ? (left + right) / 2 : split;
}
export async function pageLayout(page: PDFPageProxy, smart = true) {
  const content = await page.getTextContent();
  const suspect = content.items.filter(
    (item): item is TextItem =>
      "str" in item && /[!"#$%\uFFFF\uFFFD]/u.test(item.str),
  );
  if (suspect.some((item) => !page.commonObjs.has(item.fontName)))
    await page.getOperatorList();
  const repaired = new Set<TextItem>();
  for (const item of suspect) {
    if (!page.commonObjs.has(item.fontName)) continue;
    const font = page.commonObjs.get(item.fontName);
    const em = Math.hypot(item.transform[0], item.transform[1]);
    const text = readSubsetText(item.str, (1000 * item.width) / em, font);
    if (text !== item.str) {
      repaired.add(item);
      item.str = text;
    }
  }
  // Repaired letters need the alphabetic subset of the same typeface.
  const faces = new Map<string, string>();
  const faceName = (id: string) =>
    page.commonObjs.has(id)
      ? page.commonObjs.get(id).name?.replace(/^[A-Z]{6}\+/, "")
      : undefined;
  if (repaired.size) {
    for (const item of content.items) {
      if ("str" in item && /[a-z]{3}/i.test(item.str) && !repaired.has(item)) {
        const name = faceName(item.fontName);
        if (name) faces.set(name, item.fontName);
      }
    }
  }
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
      Math.abs(row[0].y - a.y) >
        Math.max(
          2,
          Math.min(row[0].h, a.h) *
            (Math.min(row[0].h, a.h) < Math.max(row[0].h, a.h) * 0.88
              ? 0.62
              : 0.35),
        )
    ) {
      row = [];
      rows.push(row);
    }
    row.push(a);
  }
  rows.forEach((row) => row.sort((a, b) => a.x - b.x));
  // Count independent runs of text on each side. Captions, figures and
  // unequal font sizes frequently put the two columns on different baselines.
  const split = smart ? findGutter(rows, v.width) : 0;
  const abstract =
    page.pageNumber === 1
      ? rows.find((row) =>
          row.some((a) => /^abstract[.:]?$/i.test(a.item.str.trim())),
        )?.[0].y
      : undefined;
  const order: Placed[] = [];
  let right: Placed[] = [];
  rows.forEach((row, i) => {
    const wide =
      (abstract !== undefined && row[0].y < abstract - 2) ||
      (split &&
        row.some(
          (a) =>
            a.x < split - v.width * 0.009 &&
            a.x + a.w > split + v.width * 0.009,
        ));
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
  return {
    content,
    order,
    columns: !!split,
    excerptFace: (item: TextItem) =>
      repaired.has(item) ? faces.get(faceName(item.fontName)) : item.fontName,
  };
}
export { streamAI } from "./translationStream";
