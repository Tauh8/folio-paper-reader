import type { MarkdownBlock } from "./pdfMarkdown.ts";
import type { PdfPageLink } from "./pdfLinks.ts";
import type { Placed } from "./readingOrder.ts";
import { cleanText } from "./pdfText.ts";

export type BlockLink = {
  text: string;
  kind: "external" | "internal";
  url?: string;
  page?: number;
  y?: number;
};

export type MarkdownLinkTarget = {
  blockId?: string;
  page: number;
  y?: number;
  label: string;
  preview?: string;
};

export type MarkdownTargetIndex = {
  references: Map<string, MarkdownLinkTarget>;
  figures: Map<string, MarkdownLinkTarget>;
  tables: Map<string, MarkdownLinkTarget>;
  sections: Map<string, MarkdownLinkTarget>;
  equations: Map<string, MarkdownLinkTarget>;
  footnotes: Map<string, MarkdownLinkTarget>;
};

export type CrossRefSegment =
  | { kind: "text"; value: string }
  | {
      kind: "ref";
      value: string;
      target: MarkdownLinkTarget | null;
    };

const INTERNAL_HREF_RE = /^#folio-dest-p(\d+)(?:-y(\d+))?$/;
const PAGE_HREF_RE = /^#page-(\d+)$/;

export function formatInternalHref(page: number, y?: number): string {
  const p = Math.max(1, Math.round(page));
  if (typeof y === "number" && Number.isFinite(y)) {
    const permille = Math.max(0, Math.min(1000, Math.round(y * 1000)));
    return `#folio-dest-p${p}-y${permille}`;
  }
  return `#folio-dest-p${p}`;
}

export function parseInternalHref(
  href: string,
): { page: number; y?: number } | null {
  const m = INTERNAL_HREF_RE.exec(href.trim());
  if (m) {
    const page = Number(m[1]);
    const y = m[2] !== undefined ? Number(m[2]) / 1000 : undefined;
    return page >= 1 ? { page, y } : null;
  }
  const p = PAGE_HREF_RE.exec(href.trim());
  if (p) {
    const page = Number(p[1]);
    return page >= 1 ? { page } : null;
  }
  return null;
}

/**
 * Strip app-internal `#folio-dest-...` anchors back into clean readable text
 * when exporting Markdown files, while keeping all external links intact.
 */
export function stripInternalLinksForExport(text: string): string {
  return text.replace(/\[([^\]\n]+)\]\(#folio-dest-p\d+(?:-y\d+)?\)/g, "$1");
}

const STANDARD_INTERNAL_ANCHOR_RE =
  /^(?:\[?\s*\d+(?:\s*[,–-]\s*\d+)*\s*\]?|(?:Figures?|Figs?\.?|Tables?|Tabs?\.?|Equations?|Eqs?\.?|Sections?|Secs?\.?|Appendix|图|表|式|公式|第\s*[\dIVX]+)\s*[\dA-Za-zIVX.()-]*)$/i;

function charWeight(ch: string): number {
  if (ch === " ") return 0.45;
  if (/[ilI1.,;:'"|!()[\]ftjr]/.test(ch)) return 0.55;
  if (/[mwMW@]/.test(ch)) return 1.35;
  if (/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) return 1.65;
  return 1.0;
}

function snapWordBoundary(
  str: string,
  idx: number,
  side: "start" | "end",
): number {
  const len = str.length;
  const i = Math.max(0, Math.min(len, idx));
  const isWord = (c: string | undefined) =>
    !!c && /[A-Za-z0-9_\-\u4e00-\u9fff]/.test(c);
  if (side === "start") {
    if (i > 0 && i < len && isWord(str[i - 1]) && isWord(str[i])) {
      let left = i;
      while (left > 0 && isWord(str[left - 1])) left--;
      let right = i;
      while (right < len && isWord(str[right])) right++;
      return i - left <= (right - left) * 0.55 ? left : right;
    }
    return i;
  }
  if (i > 0 && i < len && isWord(str[i - 1]) && isWord(str[i])) {
    let left = i;
    while (left > 0 && isWord(str[left - 1])) left--;
    let right = i;
    while (right < len && isWord(str[right])) right++;
    return i - left >= (right - left) * 0.4 ? right : left;
  }
  return i;
}

function extractItemSubSpan(
  str: string,
  il: number,
  ir: number,
  ll: number,
  lr: number,
): string {
  const itemW = Math.max(1e-5, ir - il);
  const relStart = Math.max(0, Math.min(1, (Math.max(il, ll) - il) / itemW));
  const relEnd = Math.max(0, Math.min(1, (Math.min(ir, lr) - il) / itemW));
  if (relEnd <= relStart) return "";

  const cum: number[] = [0];
  let total = 0;
  for (let i = 0; i < str.length; i++) {
    total += charWeight(str[i]);
    cum.push(total);
  }
  if (total <= 0) return "";

  const startW = relStart * total;
  const endW = relEnd * total;
  let startIdx = 0;
  while (startIdx < str.length && cum[startIdx + 1] < startW) startIdx++;
  let endIdx = startIdx;
  while (endIdx < str.length && cum[endIdx] < endW) endIdx++;

  // If link covers a bracketed citation like `[1]` cleanly inside a single run, include the brackets.
  startIdx = snapWordBoundary(str, startIdx, "start");
  endIdx = snapWordBoundary(str, endIdx, "end");
  if (
    startIdx > 0 &&
    str[startIdx - 1] === "[" &&
    endIdx < str.length &&
    str[endIdx] === "]"
  ) {
    startIdx--;
    endIdx++;
  }
  let slice = str.slice(startIdx, endIdx).trim();
  slice = slice.replace(/^[.,;:\s]+|[.,;:\s]+$/g, "");
  return slice;
}

function extractOverlapText(
  item: Placed,
  link: PdfPageLink,
  width: number,
  height: number,
): string | null {
  if (!width || !height || item.w <= 0 || item.h <= 0) return null;
  const il = item.x / width;
  const ir = (item.x + item.w) / width;
  const it = (item.y - item.h * 0.85) / height;
  const ib = (item.y + item.h * 0.2) / height;
  const [ll, lt, lr, lb] = link.rect;
  const ovW = Math.min(ir, lr) - Math.max(il, ll);
  const ovH = Math.min(ib, lb) - Math.max(it, lt);
  if (ovW <= 0 || ovH <= 0) return null;
  const itemW = Math.max(1e-5, ir - il);
  const itemH = Math.max(1e-5, ib - it);
  const linkW = Math.max(1e-5, lr - ll);
  const vCov = Math.max(ovH / itemH, ovH / Math.max(1e-5, lb - lt));
  if (vCov < 0.35) return null;

  const str = item.item.str.replace(/\u00ad/g, "");
  if (!str.trim()) return null;

  if (ovW / itemW >= 0.72) {
    return str;
  }
  if (ovW / linkW >= 0.35) {
    const sub = extractItemSubSpan(str, il, ir, ll, lr);
    return sub || null;
  }
  return null;
}

function escapeMdLinkLabel(s: string) {
  return s.replace(/([[\]])/g, "\\$1");
}

function normalizeUrlForCompare(u: string) {
  return u
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^mailto:/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Inspect the placed text items of a Markdown block against the page's PDF link
 * annotations. Returns:
 *   - `links`: structured `BlockLink[]` metadata for runtime fallback resolution
 *   - `text`: block text enriched with `[anchor](url)` for external hyperlinks
 *     whose visible text is not already the raw URL, and `[anchor](#folio-dest-...)`
 *     for non-standard internal PDF links (e.g. "Theorem 1", "our proof").
 */
export function attachPdfLinksToBlockText(
  text: string,
  items: Placed[],
  pageLinks: PdfPageLink[] | undefined,
  width: number,
  height: number,
): { text: string; links?: BlockLink[] } {
  if (!text || !items.length || !pageLinks?.length) {
    return { text };
  }

  // Evaluate each non-action PDF link against every item in the block so both
  // multi-item phrases AND multiple links inside a single long PDF text run work.
  type Run = { link: PdfPageLink; parts: string[] };
  const runs: Run[] = [];
  for (const link of pageLinks) {
    if (link.target.kind === "action") continue;
    const parts: string[] = [];
    for (const item of items) {
      const piece = extractOverlapText(item, link, width, height);
      if (piece) parts.push(piece);
    }
    if (parts.length) {
      runs.push({ link, parts });
    }
  }

  if (!runs.length) return { text };

  const blockLinks: BlockLink[] = [];
  const seen = new Set<string>();
  let enriched = text;

  for (const run of runs) {
    const label = cleanText(run.parts.join(" ").replace(/\s+/g, " ")).trim();
    if (!label) continue;
    if (run.link.target.kind === "external") {
      const url = run.link.target.url;
      const key = `ext|${label}|${url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      blockLinks.push({ text: label, kind: "external", url });

      // If visible text is already the bare URL/email, leave plain text clean
      // because `inlineRich.ts` auto-links bare URLs & emails natively.
      const normLabel = normalizeUrlForCompare(label);
      const normUrl = normalizeUrlForCompare(url);
      if (
        normLabel === normUrl ||
        /^https?:\/\//i.test(label) ||
        enriched.includes(`](${url})`)
      ) {
        continue;
      }
      if (label.length >= 2 && label.length <= 120) {
        const idx = enriched.indexOf(label);
        if (idx >= 0) {
          // Ensure we are not already inside a Markdown link `[...](...)`.
          const before = enriched.slice(Math.max(0, idx - 2), idx);
          const after = enriched.slice(
            idx + label.length,
            idx + label.length + 2,
          );
          if (!before.endsWith("[") && !after.startsWith("](")) {
            enriched =
              enriched.slice(0, idx) +
              `[${escapeMdLinkLabel(label)}](${url})` +
              enriched.slice(idx + label.length);
          }
        }
      }
    } else if (run.link.target.kind === "internal") {
      const { page, y } = run.link.target;
      const key = `int|${label}|${page}|${Math.round((y ?? 0) * 100)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      blockLinks.push({ text: label, kind: "internal", page, y });

      // Standard citations/figures/tables/sections/equations are resolved cleanly
      // by our Document Target Index (and fall back to `block.links`). Only wrap
      // non-standard anchor phrases (e.g. "Theorem 1", "Algorithm 2", "our proof")
      // so translation keeps their exact jump anchor!
      if (
        label.length >= 3 &&
        label.length <= 80 &&
        !STANDARD_INTERNAL_ANCHOR_RE.test(label) &&
        !/[\[\]()]/.test(label)
      ) {
        const href = formatInternalHref(page, y);
        const idx = enriched.indexOf(label);
        if (idx >= 0) {
          const before = enriched.slice(Math.max(0, idx - 2), idx);
          const after = enriched.slice(
            idx + label.length,
            idx + label.length + 2,
          );
          if (!before.endsWith("[") && !after.startsWith("](")) {
            enriched =
              enriched.slice(0, idx) +
              `[${label}](${href})` +
              enriched.slice(idx + label.length);
          }
        }
      }
    }
  }

  return {
    text: enriched,
    links: blockLinks.length ? blockLinks : undefined,
  };
}

const ROMAN_TO_ARABIC: Record<string, string> = {
  i: "1",
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6",
  vii: "7",
  viii: "8",
  ix: "9",
  x: "10",
  xi: "11",
  xii: "12",
  xiii: "13",
  xiv: "14",
  xv: "15",
};
const ARABIC_TO_ROMAN: Record<string, string> = Object.fromEntries(
  Object.entries(ROMAN_TO_ARABIC).map(([r, a]) => [a, r]),
);

function normalizeSectionKey(raw: string): string[] {
  const cleaned = raw
    .trim()
    .replace(/[-–—]/g, ".")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (!cleaned) return [];
  const keys = new Set<string>([cleaned]);
  const parts = cleaned.split(".");
  if (parts[0] && ROMAN_TO_ARABIC[parts[0]]) {
    keys.add([ROMAN_TO_ARABIC[parts[0]], ...parts.slice(1)].join("."));
  }
  if (parts[0] && ARABIC_TO_ROMAN[parts[0]]) {
    keys.add([ARABIC_TO_ROMAN[parts[0]], ...parts.slice(1)].join("."));
  }
  return [...keys];
}

function compactPreview(text: string, max = 96): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

/**
 * Build an O(1) cross-reference target index from `blocks` so citations (`[15]`),
 * figures (`Fig. 2` / `图 2`), tables (`Table 1` / `表 1`), sections (`Sec. 3.1` /
 * `第 3.1 节` / `Appendix A`), equations (`Eq. (4)` / `式 4`), and footnotes work
 * immediately on both newly extracted and previously cached translated papers.
 */
export function buildMarkdownTargetIndex(
  blocks: MarkdownBlock[],
): MarkdownTargetIndex {
  const references = new Map<string, MarkdownLinkTarget>();
  const figures = new Map<string, MarkdownLinkTarget>();
  const tables = new Map<string, MarkdownLinkTarget>();
  const sections = new Map<string, MarkdownLinkTarget>();
  const equations = new Map<string, MarkdownLinkTarget>();
  const footnotes = new Map<string, MarkdownLinkTarget>();

  const visualById = new Map<string, MarkdownBlock>();
  for (const b of blocks) {
    if (b.kind === "figure" || b.kind === "table" || b.kind === "formula") {
      visualById.set(b.id, b);
    }
  }

  for (const b of blocks) {
    if (b.omitted) continue;
    const raw = b.text.trim();
    const trans = (b.translation || "").trim();

    if (b.kind === "reference") {
      const m = /^\[(\d{1,4})\]/.exec(raw) || /^(\d{1,4})\.\s+\S/.exec(raw);
      if (m && !references.has(m[1])) {
        references.set(m[1], {
          blockId: b.id,
          page: b.page,
          y: b.y,
          label: `参考文献 [${m[1]}]`,
          preview: compactPreview(raw),
        });
      }
      continue;
    }

    if (b.kind === "caption") {
      const targetVisual = b.captionFor
        ? visualById.get(b.captionFor)
        : undefined;
      const targetBlockId = targetVisual?.id || b.id;
      const targetPage = targetVisual?.page ?? b.page;
      const targetY = targetVisual?.y ?? b.y;
      const preview = compactPreview(trans || raw);

      const figMatch =
        /^(?:Fig(?:ure)?\.?|图)\s*([A-Z]\.?\d+(?:\.\d+)?|[IVX]+|\d+(?:\.\d+)?)/i.exec(
          raw,
        ) ||
        /^(?:Fig(?:ure)?\.?|图)\s*([A-Z]\.?\d+(?:\.\d+)?|[IVX]+|\d+(?:\.\d+)?)/i.exec(
          trans,
        );
      if (figMatch) {
        const key = figMatch[1].replace(/\.$/, "").toLowerCase();
        if (!figures.has(key)) {
          figures.set(key, {
            blockId: targetBlockId,
            page: targetPage,
            y: targetY,
            label: `图 ${figMatch[1]}`,
            preview,
          });
        }
      }

      const tabMatch =
        /^(?:Table|Tab\.?|表)\s*([A-Z]\.?\d+(?:\.\d+)?|[IVX]+|\d+(?:\.\d+)?)/i.exec(
          raw,
        ) ||
        /^(?:Table|Tab\.?|表)\s*([A-Z]\.?\d+(?:\.\d+)?|[IVX]+|\d+(?:\.\d+)?)/i.exec(
          trans,
        );
      if (tabMatch) {
        const key = tabMatch[1].replace(/\.$/, "").toLowerCase();
        if (!tables.has(key)) {
          tables.set(key, {
            blockId: targetBlockId,
            page: targetPage,
            y: targetY,
            label: `表 ${tabMatch[1]}`,
            preview,
          });
        }
      }
      continue;
    }

    if (b.kind === "heading") {
      const preview = compactPreview(trans || raw);
      const secMatch =
        /^(?:(?:Section|Sec\.?|Appendix|附录|第)\s*)?([IVX]{1,5}(?:\.[A-Z0-9]+)*|\d+(?:\.\d+){0,3}|[A-Z](?:\.\d+){0,3})(?:\.|\)|(?:\s*节)|(?=\s+\S))/i.exec(
          raw,
        );
      if (secMatch && secMatch[1] === secMatch[1].toUpperCase()) {
        for (const key of normalizeSectionKey(secMatch[1])) {
          if (!sections.has(key)) {
            sections.set(key, {
              blockId: b.id,
              page: b.page,
              y: b.y,
              label: preview,
              preview,
            });
          }
        }
      }
      continue;
    }

    if (b.kind === "formula") {
      const tagRaw = b.formulaTag || "";
      const tagMatch =
        /\(?\s*([A-Z]\.\d+|\d+(?:\.\d+)*[a-z]?)\s*\)?/.exec(tagRaw) ||
        /\(\s*([A-Z]\.\d+|\d+(?:\.\d+)*[a-z]?)\s*\)\s*$/.exec(raw);
      if (tagMatch) {
        const key = tagMatch[1].toLowerCase();
        if (!equations.has(key)) {
          equations.set(key, {
            blockId: b.id,
            page: b.page,
            y: b.y,
            label: `公式 (${tagMatch[1]})`,
            preview: `第 ${b.page} 页 · 公式 (${tagMatch[1]})`,
          });
        }
      }
      continue;
    }

    if (b.kind === "footnote") {
      const fnMatch = /^(?:\[?(\d{1,3})\]?|[¹²³⁴⁵⁶⁷⁸⁹])/.exec(raw);
      if (fnMatch) {
        const superMap: Record<string, string> = {
          "¹": "1",
          "²": "2",
          "³": "3",
          "⁴": "4",
          "⁵": "5",
          "⁶": "6",
          "⁷": "7",
          "⁸": "8",
          "⁹": "9",
        };
        const num = fnMatch[1] || superMap[fnMatch[0]] || "";
        if (num) {
          const target: MarkdownLinkTarget = {
            blockId: b.id,
            page: b.page,
            y: b.y,
            label: `脚注 ${num}`,
            preview: compactPreview(trans || raw),
          };
          if (!footnotes.has(`${b.page}:${num}`)) {
            footnotes.set(`${b.page}:${num}`, target);
          }
          if (!footnotes.has(num)) {
            footnotes.set(num, target);
          }
        }
      }
      continue;
    }

    if (b.kind === "paragraph") {
      // Fallback indexing for text-only captions/references that weren't tagged
      // as dedicated caption/reference blocks (dedicated blocks still take priority).
      const preview = compactPreview(trans || raw);
      const refM = /^\[(\d{1,4})\]\s+\S/.exec(raw);
      if (refM && !references.has(refM[1])) {
        references.set(refM[1], {
          blockId: b.id,
          page: b.page,
          y: b.y,
          label: `参考文献 [${refM[1]}]`,
          preview: compactPreview(raw),
        });
      }
      const figM =
        /^(?:Fig(?:ure)?\.?|图)\s*([A-Z]\.?\d+(?:\.\d+)?|\d+(?:\.\d+)?)(?:[:.]|\s+[-—–])/i.exec(
          raw,
        );
      if (figM) {
        const key = figM[1].replace(/\.$/, "").toLowerCase();
        if (!figures.has(key)) {
          figures.set(key, {
            blockId: b.id,
            page: b.page,
            y: b.y,
            label: `图 ${figM[1]}`,
            preview,
          });
        }
      }
      const tabM =
        /^(?:Table|Tab\.?|表)\s*([A-Z]\.?\d+(?:\.\d+)?|\d+(?:\.\d+)?)(?:[:.]|\s+[-—–])/i.exec(
          raw,
        );
      if (tabM) {
        const key = tabM[1].replace(/\.$/, "").toLowerCase();
        if (!tables.has(key)) {
          tables.set(key, {
            blockId: b.id,
            page: b.page,
            y: b.y,
            label: `表 ${tabM[1]}`,
            preview,
          });
        }
      }
    }
  }

  return { references, figures, tables, sections, equations, footnotes };
}

function findBlockLinkFallback(
  rawToken: string,
  blockLinks?: BlockLink[],
): MarkdownLinkTarget | null {
  if (!blockLinks?.length) return null;
  const clean = rawToken.trim().toLowerCase();
  const digits = clean.replace(/^[^\da-z]+|[^\da-z]+$/g, "");
  for (const bl of blockLinks) {
    if (bl.kind !== "internal" || !bl.page) continue;
    const bt = bl.text.trim().toLowerCase();
    if (
      bt === clean ||
      (digits &&
        (bt === digits ||
          bt === `[${digits}]` ||
          bt.includes(clean) ||
          clean.includes(bt)))
    ) {
      return {
        page: bl.page,
        y: bl.y,
        label: `第 ${bl.page} 页`,
        preview: `跳转到第 ${bl.page} 页`,
      };
    }
  }
  return null;
}

const CROSS_REF_RE =
  /(\[\s*\d{1,4}(?:\s*[,，;；–—-]\s*\d{1,4})*\s*\]|(?:Figures?|Figs?\.?|图)\s*(?:[A-Z]\.?)?\d+(?:\.\d+)?[a-z]?(?![A-Za-z])|(?:Tables?|Tabs?\.?|表)\s*(?:[A-Z]\.?)?\d+(?:\.\d+)?[a-z]?(?![A-Za-z])|(?:Equations?|Eqs?\.?|公式|式)\s*\(?\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)?(?![A-Za-z])|(?:Sections?|Secs?\.?|Appendix|附录)\s+(?:[IVX]{1,5}(?:\.[A-Z0-9]+)*|[A-Z](?:\.\d+)*|\d+(?:\.\d+){0,3})(?![A-Za-z])|(?:Secs?\.|附录)\s*(?:[IVX]{1,5}(?:\.[A-Z0-9]+)*|[A-Z](?:\.\d+)*|\d+(?:\.\d+){0,3})(?![A-Za-z])|第\s*(?:[IVX]{1,5}|\d+(?:\.\d+){0,3})\s*[节章])/gi;

function lookupSingleRef(
  token: string,
  index: MarkdownTargetIndex | undefined,
  blockLinks?: BlockLink[],
): MarkdownLinkTarget | null {
  if (!index) return findBlockLinkFallback(token, blockLinks);

  // Figures: Fig. 2, Figure 2a, 图 2, 图 A.1
  let m = /^(?:Figures?|Figs?\.?|图)\s*([A-Z]?\.?\d+(?:\.\d+)?)[a-z]?$/i.exec(
    token,
  );
  if (m) {
    const key = m[1].replace(/\.$/, "").toLowerCase();
    return index.figures.get(key) ?? findBlockLinkFallback(token, blockLinks);
  }

  // Tables: Table 1, Tab. 2, 表 1
  m = /^(?:Tables?|Tabs?\.?|表)\s*([A-Z]?\.?\d+(?:\.\d+)?)[a-z]?$/i.exec(token);
  if (m) {
    const key = m[1].replace(/\.$/, "").toLowerCase();
    return index.tables.get(key) ?? findBlockLinkFallback(token, blockLinks);
  }

  // Equations: Eq. (4), Equation 8, 式 (8), 公式 4
  m =
    /^(?:Equations?|Eqs?\.?|公式|式)\s*\(?\s*([A-Z]\.\d+|\d+(?:\.\d+)*[a-z]?)\s*\)?$/i.exec(
      token,
    );
  if (m) {
    const key = m[1].toLowerCase();
    return (
      index.equations.get(key) ??
      index.equations.get(key.replace(/[a-z]$/, "")) ??
      findBlockLinkFallback(token, blockLinks)
    );
  }

  // Sections & Appendices: Sec. 3.1, Section 2, Section III, Appendix A, 附录 C.1, 第 3.2 节
  m =
    /^(?:Sections?|Secs?\.?|Appendix|附录)\s*([IVX]{1,5}(?:\.[A-Z0-9]+)*|[A-Z](?:\.\d+)*|\d+(?:\.\d+){0,3})$/i.exec(
      token,
    ) || /^第\s*([IVX]{1,5}|\d+(?:\.\d+){0,3})\s*[节章]$/i.exec(token);
  if (m) {
    for (const key of normalizeSectionKey(m[1])) {
      const hit = index.sections.get(key);
      if (hit) return hit;
    }
    return findBlockLinkFallback(token, blockLinks);
  }

  return findBlockLinkFallback(token, blockLinks);
}

/**
 * Split plain text into prose chunks and cross-reference chips (`[2, 15]`,
 * `Fig. 2`, `图 2`, `Table 1`, `表 1`, `Sec. 3.1`, `第 3 节`, `Eq. (4)`, `式 8`).
 * Multi-citation groups like `[2, 15, 45]` are split into individual clickable
 * citation numbers so each jumps straight to its own reference entry!
 */
export function tokenizeCrossReferences(
  text: string,
  index?: MarkdownTargetIndex,
  blockLinks?: BlockLink[],
): CrossRefSegment[] {
  if (!text) return [];
  const out: CrossRefSegment[] = [];
  let last = 0;

  for (const m of text.matchAll(CROSS_REF_RE)) {
    const start = m.index!;
    const raw = m[0];
    if (start > last) {
      out.push({ kind: "text", value: text.slice(last, start) });
    }

    if (raw.startsWith("[") && raw.endsWith("]")) {
      // Split compound citations like `[2, 15, 45]` or `[1–3]` into individual clickable numbers.
      const inner = raw.slice(1, -1);
      const parts = inner.split(/(\d{1,4})/g);
      const hasAnyTarget = parts.some(
        (part, i) =>
          i % 2 === 1 &&
          (index?.references.has(part) ||
            !!findBlockLinkFallback(`[${part}]`, blockLinks)),
      );
      if (hasAnyTarget) {
        out.push({ kind: "text", value: "[" });
        parts.forEach((part, i) => {
          if (!part) return;
          if (i % 2 === 1) {
            const target =
              index?.references.get(part) ??
              findBlockLinkFallback(`[${part}]`, blockLinks);
            out.push({ kind: "ref", value: part, target });
          } else {
            out.push({ kind: "text", value: part });
          }
        });
        out.push({ kind: "text", value: "]" });
      } else {
        out.push({ kind: "ref", value: raw, target: null });
      }
    } else {
      const target = lookupSingleRef(raw, index, blockLinks);
      out.push({ kind: "ref", value: raw, target });
    }

    last = start + raw.length;
  }

  if (last < text.length) {
    out.push({ kind: "text", value: text.slice(last) });
  }
  return out;
}
