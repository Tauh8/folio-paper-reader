import { marginLineNumbers } from "./bodyLayout";
import { fileGet, pageLayout, pdfLib, pdfOptions, type Paper } from "./data";
import { libraryUrl } from "./marks";
import { abstractSection } from "./pdfText";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";

async function firstAbstract(doc: PDFDocumentProxy) {
  let pages = "",
    contentOrder = "";
  for (let n = 1; n <= Math.min(2, doc.numPages); n++) {
    const page = await doc.getPage(n);
    const { order, content } = await pageLayout(page);
    const lineNumbers = marginLineNumbers(
      order,
      page.getViewport({ scale: 1 }).width,
    );
    const cleanOrder = lineNumbers.size
      ? order.filter((run) => !lineNumbers.has(run))
      : order;
    pages +=
      "\n" +
      cleanOrder
        .map((run, i) => {
          const prev = cleanOrder[i - 1];
          const prefix = !prev
            ? ""
            : run.line !== prev.line || run.col !== prev.col
              ? "\n"
              : run.prefix;
          return prefix + run.item.str;
        })
        .join("");
    contentOrder +=
      "\n" +
      content.items
        .map((item) =>
          "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
        )
        .join("");
    for (const text of [pages, contentOrder]) {
      const section = abstractSection(text);
      if (section?.text && (section.ended || n === doc.numPages))
        return section.text;
    }
  }
  return "";
}

async function fromPdf(paper: Paper) {
  const blob =
    !paper.pdfUrl && (await fileGet(paper.id).catch(() => undefined));
  const url = paper.pdfUrl.startsWith("https://arxiv.org/pdf/")
    ? "/api/papers/" + encodeURIComponent(paper.id)
    : paper.pdfUrl || libraryUrl(paper.id) + "/file";
  const lib = await pdfLib();
  const task = lib.getDocument({
    ...pdfOptions,
    ...(blob ? { data: await blob.arrayBuffer() } : { url }),
    disableStream: true,
    disableAutoFetch: true,
  });
  // A stalled range request or password prompt must not block title translation.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(""), 6000);
  });
  try {
    return await Promise.race([task.promise.then(firstAbstract), timeout]);
  } finally {
    clearTimeout(timer);
    void task.destroy().catch(() => {});
  }
}

export async function paperAbstract(paper: Paper) {
  if (paper.abstract?.trim()) return paper.abstract.trim().slice(0, 12000);
  if (paper.availability !== "reference") {
    const text = await fromPdf(paper).catch(() => "");
    if (text) return text;
  }
  const doi =
    paper.doi ||
    paper.sourceUrl.match(/^https?:\/\/(?:dx\.)?doi\.org\/(.+)$/i)?.[1];
  if (!doi || !/^10\.\d{4,9}\/\S+$/i.test(doi)) return "";
  try {
    const res = await fetch(
      "https://api.crossref.org/works/" + encodeURIComponent(doi),
      {
        signal: AbortSignal.timeout(3500),
        credentials: "omit",
      },
    );
    if (!res.ok) return "";
    const { message } = (await res.json()) as {
      message?: { DOI?: string; abstract?: string };
    };
    if (
      message?.DOI?.toLowerCase() !== doi.toLowerCase() ||
      typeof message.abstract !== "string"
    )
      return "";
    // Crossref returns JATS markup; extract text without attaching it to the page.
    const xml = new DOMParser().parseFromString(
      '<root xmlns:jats="http://www.ncbi.nlm.nih.gov/JATS1" xmlns:mml="http://www.w3.org/1998/Math/MathML" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        message.abstract +
        "</root>",
      "application/xml",
    );
    if (xml.querySelector("parsererror")) return "";
    const paragraphs = Array.from(xml.getElementsByTagNameNS("*", "p"));
    const text = paragraphs.length
      ? paragraphs.map((p) => p.textContent).join(" ")
      : xml.documentElement.textContent || "";
    return text
      .replace(/^\s*Abstract\b[.:\s]*/i, "")
      .trim()
      .slice(0, 12000);
  } catch {
    return "";
  }
}
