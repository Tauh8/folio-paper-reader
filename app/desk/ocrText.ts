import { libraryUrl } from "./libraryApi.ts";
import type {
  PDFPageProxy,
  TextContent,
  TextItem,
} from "pdfjs-dist/types/src/display/api";

type Line = [string, number, number, number, number];
type Viewport = ReturnType<PDFPageProxy["getViewport"]>;

// A page number alone is common on raster pages or pages with outlined glyphs.
export function needsTextLayer(items: TextContent["items"]) {
  const text = items.filter((a): a is TextItem => "str" in a && !!a.str.trim());
  return (
    text.length === 0 ||
    (text.length === 1 && /^\d{1,5}$/.test(text[0].str.trim()))
  );
}

export function recognizedItems(lines: Line[], v: Viewport): TextItem[] {
  return lines.map(([str, left, top, right, bottom]) => {
    // OCR uses the upright rendered page. Invert its viewport so PDF.js
    // applies the crop offset and rotation exactly once, even on /Rotate pages.
    const h = (bottom - top) * v.height;
    const x = left * v.width,
      y = top * v.height + h * 0.83;
    const [e, f] = v.convertToPdfPoint(x, y);
    const [a, b] = v.convertToPdfPoint(x + h, y);
    const [c, d] = v.convertToPdfPoint(x, y - h);
    return {
      str,
      dir: "ltr",
      fontName: "FolioOCR",
      width: (right - left) * v.width,
      height: h,
      transform: [a - e, b - f, c - e, d - f, e, f],
      hasEOL: true,
    };
  });
}

export async function recognizeText(
  page: PDFPageProxy,
  pid: string,
  signal: AbortSignal,
): Promise<TextContent | null> {
  const url = libraryUrl(pid) + "/ocr/" + page.pageNumber;
  const response = await fetch(url, {
    method: "POST",
    headers: { "X-Reader-Action": "1" },
    signal,
  });
  if (!response.ok) return null;
  const lines: Line[] = await response.json();
  if (!lines.length) return null;
  return {
    items: recognizedItems(lines, page.getViewport({ scale: 1 })),
    styles: {
      FolioOCR: {
        fontFamily: "serif",
        ascent: 0.83,
        descent: -0.17,
        vertical: false,
      },
    },
    lang: null,
  };
}
