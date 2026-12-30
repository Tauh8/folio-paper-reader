import type {
  ClassifiedCaption,
  ClassifiedPage,
  NormBox,
} from "./bodyLayout.ts";
import type { Region } from "./layoutRegions.ts";
import { cleanText, wrapJoin } from "./pdfText.ts";
import type { Placed } from "./readingOrder.ts";
import type { PdfPageLink } from "./pdfLinks.ts";
import {
  attachPdfLinksToBlockText,
  stripInternalLinksForExport,
  type BlockLink,
} from "./markdownLinks.ts";

export type BlockKind =
  | "title"
  | "meta"
  | "heading"
  | "paragraph"
  | "caption"
  | "figure"
  | "table"
  | "formula"
  | "footnote"
  | "reference";

export type MarkdownExportMode = "translated" | "bilingual" | "original";

export type BlockImage = {
  asset: string;
  url?: string;
  width: number;
  height: number;
  box: NormBox;
};

export type MarkdownBlock = {
  id: string;
  kind: BlockKind;
  level?: number;
  page: number;
  endPage?: number;
  y: number;
  col?: number;
  text: string;
  translation?: string;
  image?: BlockImage;
  captionFor?: string;
  skipTranslate?: boolean;
  /** Marked by semantic LLM filtering as non-content header/footer/venue/copyright boilerplate */
  omitted?: boolean;
  /** Verified LaTeX source for display formulas (rendered via KaTeX instead of image) */
  formulaLatex?: string;
  /** Right-aligned equation number/tag e.g. "(4)" or "(3.2)" */
  formulaTag?: string;
  /** Number of verification rounds attempted for formula LaTeX reconstruction */
  formulaRounds?: number;
  /** PDF hyperlinks overlapping this block (external URLs and internal page destinations) */
  links?: BlockLink[];
};

export type FullTextDocument = {
  version: 1;
  paperId: string;
  title: string;
  pages: number;
  parsedPages: number;
  language: string;
  academic: boolean;
  model?: string;
  updatedAt: number;
  blocks: MarkdownBlock[];
};

export type ExtractionState = {
  inReferences: boolean;
};

type LineRow = {
  col: number;
  line: number;
  items: Placed[];
  x0: number;
  x1: number;
  y: number;
  maxH: number;
  text: string;
  fonts: Set<string>;
};

const terminalPunct = /[.!?。！？:：;；][)"’”\]》」]*$/;
const sentenceEndPunct = /[.!?。！？][)"’”\]》」]*$/;
const listItemStart =
  /^(?:[•◦▪▫●■▸–—-]\s+\S|\(\s*(?:\d{1,2}|[a-z]|i{1,3}|iv|vi{0,3})\s*\)\s+\S|\d{1,2}\)\s+\S)/;
const referenceItemStart = /^(?:\[\d{1,4}\]|\d{1,4}\.\s+[A-Z\u4e00-\u9fff])/;
const referenceHeadingRe =
  /^(?:(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+)?(?:references|bibliography|works\s+cited|参考文献)\s*$/i;
const abstractLeadRe = /^(abstract|摘\s*要)\s*(?:[—–\-:：.]\s*|\s*$)(.*)$/i;
const numberedHeadingPrefixRe =
  /^(?:[IVX]{1,5}\.\s+(?:[A-Z][A-Za-z0-9-]*|[\u4e00-\u9fff])|\d+(?:\.\d+){0,3}\.?\s+(?:[A-Z][A-Za-z0-9-]*|[\u4e00-\u9fff])|[A-Z](?:\.\d+)+\.?\s+(?:[A-Z][A-Za-z0-9-]*|[\u4e00-\u9fff])|[A-Z]\.\s+(?:[A-Z][A-Za-z0-9-]*|[\u4e00-\u9fff])|[A-Z]\s+(?:[A-Z][A-Za-z]{2,}|[\u4e00-\u9fff]))/;
const namedHeadingRe =
  /^(?:abstract|introduction|related\s+work|background|preliminaries|problem\s+(?:statement|formulation|definition)|method(?:ology|s)?|approach|experiments?|evaluation|results?|discussion|limitations?(?:\s+and\s+conclusions?)?|conclusions?|future\s+work|acknowledg(?:e)?ments?|references|bibliography|appendix(?:\s+[A-Z0-9]+)?|appendices|supplementary(?:\s+materials?)?|supplemental(?:\s+materials?)?|supporting\s+information|ethics\s+statement|ethical\s+considerations?|broader\s+impact|impact\s+statement|reproducibility(?:\s+statement|\s+checklist)?|neurips\s+paper\s+checklist|paper\s+checklist|checklist|author\s+contributions?|摘要|引言|绪论|相关工作|研究方法|方法|实验|结果|讨论|结论|局限性|致谢|参考文献|附录|补充材料)\b/i;
const namedPostRefHeadingRe =
  /^(?:appendix(?:\s+[A-Z0-9]+)?|appendices|supplementary(?:\s+materials?)?|supplemental(?:\s+materials?)?|supporting\s+information|neurips\s+paper\s+checklist|paper\s+checklist|checklist|ethics\s+statement|ethical\s+considerations?|broader\s+impact|impact\s+statement|reproducibility(?:\s+statement|\s+checklist)?|limitations?|author\s+contributions?|acknowledg(?:e)?ments?|biograph(?:y|ies)|附录(?:\s*[A-Z0-9一二三四五六七八九十]+)?|补充材料)(?:\b|$)/i;
const letteredAppendixHeadingRe =
  /^(?:[A-Z](?:\.\d+)+\.?\s+(?:[A-Z][A-Za-z0-9-]*|[\u4e00-\u9fff])|[A-Z]\.\s+(?:[A-Z][A-Za-z]{2,}|[\u4e00-\u9fff])|[A-Z]\s+(?:[A-Z][A-Za-z]{2,}|[\u4e00-\u9fff]))/;
const bareSingleLetterHeadingRe =
  /^[A-Z]\s+(?:[A-Z][A-Za-z]{2,}|[\u4e00-\u9fff])/;

function matchesCanonicalHeading(text: string): boolean {
  return numberedHeadingPrefixRe.test(text) || namedHeadingRe.test(text);
}

function matchesPostRefHeading(text: string): boolean {
  return (
    namedPostRefHeadingRe.test(text) || letteredAppendixHeadingRe.test(text)
  );
}

function looksLikeBibEntry(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^\[\d{1,4}\]/.test(t)) return true;
  if (/\b(?:19|20)\d{2}[a-z]?[.,):]/.test(t)) return true;
  if (/\bet\s+al\.?/i.test(t)) return true;
  if (
    /\b(?:arXiv|doi|proceedings|journal|transactions|preprint|pp\.|vol\.|pages\s+\d)\b/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^[A-Z]\.\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s*,/.test(t)) return true;
  return false;
}

function isCjkChar(ch: string) {
  return /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(ch);
}

function joinSegments(prev: string, next: string, context: string) {
  if (!prev) return next;
  if (!next) return prev;
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) {
    const joined = wrapJoin(prev, next, context);
    return prev.slice(0, -1) + (joined ?? "-") + next;
  }
  const lastChar = prev.at(-1) ?? "";
  const firstChar = next[0] ?? "";
  if (isCjkChar(lastChar) && isCjkChar(firstChar)) {
    return prev + next;
  }
  return prev + " " + next;
}

export function joinPlacedLines(lines: Placed[][]): string {
  if (!lines.length) return "";
  const rawLines = lines.map((row) => {
    let out = "";
    let prev: Placed | undefined;
    for (const a of row) {
      const part = a.item.str.replace(/\u00ad/g, "");
      if (!part) continue;
      if (!prev) {
        out += part;
      } else {
        const gap = a.x - prev.x - prev.w;
        const em = Math.min(prev.h, a.h);
        const touchingCitation =
          gap <= 0.04 * em &&
          ((prev.item.str.endsWith("[") && /^\d/.test(part)) ||
            (/\d$/.test(prev.item.str) && /^[,\]]/.test(part)));
        const needSpace =
          !touchingCitation &&
          (a.prefix === " " ||
            a.spaceAfter === prev.index ||
            gap > Math.max(1.2, em * 0.16));
        out += (needSpace ? " " : "") + part;
      }
      prev = a;
    }
    return out.trim();
  });
  const fullContext = rawLines.join("\n");
  let merged = "";
  for (const line of rawLines) {
    if (!line) continue;
    merged = joinSegments(merged, line, fullContext);
  }
  return cleanText(merged);
}

function buildLineRows(body: Placed[]): LineRow[] {
  const rows: LineRow[] = [];
  for (const a of body) {
    if (a.rotated) continue;
    const prev = rows.at(-1);
    if (prev && prev.col === a.col && prev.line === a.line) {
      prev.items.push(a);
      prev.x0 = Math.min(prev.x0, a.x);
      prev.x1 = Math.max(prev.x1, a.x + a.w);
      prev.maxH = Math.max(prev.maxH, a.h);
      if (a.item.fontName) prev.fonts.add(a.item.fontName);
    } else {
      const fonts = new Set<string>();
      if (a.item.fontName) fonts.add(a.item.fontName);
      rows.push({
        col: a.col,
        line: a.line,
        items: [a],
        x0: a.x,
        x1: a.x + a.w,
        y: a.y,
        maxH: a.h,
        text: "",
        fonts,
      });
    }
  }
  for (const row of rows) {
    row.text = joinPlacedLines([row.items]);
  }
  return rows.filter((r) => r.text.length > 0);
}

function inRegionLabel(
  row: LineRow,
  regions: Region[],
  labels: number[],
  minScore: number,
  width: number,
  height: number,
) {
  const cx = (row.x0 + row.x1) / 2 / width;
  const cy = (row.y - row.maxH * 0.35) / height;
  return regions.some(
    ([id, score, l, t, r, b]) =>
      labels.includes(id) &&
      score >= minScore &&
      cx >= l - 0.008 &&
      cx <= r + 0.008 &&
      cy >= t - 0.006 &&
      cy <= b + 0.006,
  );
}

function headingLevel(text: string): number {
  const trimmed = text.trim();
  if (/^\d+\.\d+/.test(trimmed) || /^[A-Z]\.\d+/.test(trimmed)) return 3;
  if (/^[a-z]\)\s+/.test(trimmed)) return 3;
  return 2;
}

const equationTagOnlyRe =
  /^[,.;:·•]*\s*\(\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)$/;
const runInLeadParagraphRe =
  /^(?:[A-Z][A-Za-z0-9\s,&/'-]{2,56}[.!?]\s+[A-Z][A-Za-z0-9'-]+(?:\s+\S+){4,}|\d{1,2}\.\s+[A-Z][A-Za-z0-9\s,&/'-]{2,48}[:.]\s+\S+(?:\s+\S+){2,})/;
const mathFragmentHeadingRe = /^\d+\s+[A-Z]{1,2}$/;
const mathLineRe =
  /(?:[=≤≥≠≈∈⊂⊆∥∑∏∫∀∃]|:=).*(?:\(\d+(?:\.\d+)*\)|[=≤≥≠≈∈∥∑∏∫])|[∥∈≤≥∑∏∫]/;

function looksLikeHeading(
  row: LineRow,
  next: LineRow | undefined,
  bodyH: number,
  bodyFace: string,
  regions: Region[],
  width: number,
  height: number,
  colWidth: number,
): boolean {
  const t = row.text.trim();
  if (!t || t.length > 130) return false;
  if (abstractLeadRe.test(t) && t.length > 24) return false;
  // Never misclassify mid-sentence lowercase lines, math equations, tabular numbers,
  // or run-in bold lead-in paragraphs ("\paragraph{Title.} Sentence...") as headings.
  if (/^[a-z]/.test(t)) return false;
  if (/[,;，；]$/.test(t)) return false;
  if (
    equationTagOnlyRe.test(t) ||
    mathLineRe.test(t) ||
    mathFragmentHeadingRe.test(t)
  )
    return false;
  if (runInLeadParagraphRe.test(t)) return false;
  if (/\b\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\b/.test(t)) return false;
  if (/:$/.test(t) && !/^(?:abstract|appendix|acknowledg)/i.test(t))
    return false;

  const wordCount = (t.match(/\S+/g) || []).length;
  const endsWithSentence =
    /[.!?。！？]$/.test(t) && !/^(?:[IVX]{1,5}|\d+(?:\.\d+)*)\.\s/.test(t);
  if (wordCount > 18 || (endsWithSentence && wordCount > 6)) return false;

  if (
    inRegionLabel(row, regions, [0], 0.44, width, height) &&
    t.length <= 115 &&
    !endsWithSentence
  ) {
    return true;
  }
  if (endsWithSentence) return false;
  if (matchesCanonicalHeading(t)) {
    const narrowEnough = row.x1 - row.x0 < colWidth * 0.92 || wordCount <= 8;
    const isBareSingleLetter = bareSingleLetterHeadingRe.test(t);
    const hasHeadingTypography =
      row.maxH >= bodyH * 1.04 || (bodyFace !== "" && !row.fonts.has(bodyFace));
    const distinctStyle = isBareSingleLetter
      ? hasHeadingTypography && wordCount <= 12
      : hasHeadingTypography ||
        /^(?:[IVX]{1,5}\.|[A-Z]\.\d+|abstract|references|bibliography|acknowledg|appendix|appendices|supplementary|neurips\s+paper\s+checklist|paper\s+checklist|摘要|引言|参考文献|附录|补充材料)/i.test(
          t,
        ) ||
        /^\d+(?:\.\d+)*\.?\s+(?:[A-Z]|[\u4e00-\u9fff])/.test(t);
    if (narrowEnough && distinctStyle) return true;
  }
  if (
    row.maxH >= bodyH * 1.15 &&
    wordCount <= 12 &&
    (!next || next.maxH < row.maxH * 0.96 || next.y - row.y > row.maxH * 1.45)
  ) {
    return true;
  }
  return false;
}

function looksLikeMetaLine(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (
    /@|university|institute|college|laboratory|department|school of|google|meta|microsoft|openai|anthropic|deepmind|nvidia|mit\b|stanford|cmu\b|berkeley|tsinghua|peking|eth\b|correspondence|equal contribution|orcid|\b(?:inc\.|corp\.|ai|lab|labs)\b/i.test(
      t,
    )
  )
    return true;
  // Comma-separated author list with superscript affiliations (never narrative body prose)
  const proseCue =
    /\b(?:we|our|this|that|these|those|which|is|are|was|were|have|has|can|will|denote|propose|present|show|consider|assume|let)\b/i;
  const wordCount = (t.match(/\S+/g) || []).length;
  if (
    t.length <= 180 &&
    !/[.!?。]$/.test(t) &&
    (t.includes(",") || /[¹²³⁴⁵⁶⁷⁸⁹∗*†‡]/.test(t)) &&
    !(wordCount >= 6 && proseCue.test(t))
  ) {
    return true;
  }
  return false;
}

function medianLineStep(rows: LineRow[], bodyH: number): number {
  const steps: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].col !== rows[i - 1].col) continue;
    const dy = rows[i].y - rows[i - 1].y;
    if (dy >= bodyH * 0.85 && dy <= bodyH * 1.85) steps.push(dy);
  }
  if (!steps.length) return bodyH * 1.24;
  steps.sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)];
}

type FlowEntry = {
  col: number;
  yStart: number;
  yEnd: number;
  blocks: MarkdownBlock[];
};

export function buildPageBlocks(
  classified: ClassifiedPage,
  regions: Region[],
  pageNumber: number,
  width: number,
  height: number,
  state: ExtractionState,
  pageLinks?: PdfPageLink[],
): MarkdownBlock[] {
  const enrichLinks = (raw: string, items: Placed[]) =>
    attachPdfLinksToBlockText(raw, items, pageLinks, width, height);
  const rows = buildLineRows(classified.body);
  const { bodyH, bodyFace } = classified;
  const lineStep = medianLineStep(rows, bodyH);

  // Repair phantom single-column splits where a short last line of a full-width (`col=0`)
  // paragraph was assigned `col=1` by a weak page-1/author gutter.
  const col2Count = rows.filter((r) => r.col === 2).length;
  const col0Count = rows.filter((r) => r.col === 0).length;
  if (col0Count > 0) {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].col !== 1) continue;
      const prev = rows[i - 1];
      const next = rows[i + 1];
      const followsCol0 =
        prev &&
        prev.col === 0 &&
        rows[i].y > prev.y &&
        rows[i].y - prev.y <= Math.max(lineStep * 1.85, bodyH * 2.3) &&
        Math.abs(rows[i].x0 - prev.x0) <= bodyH * 2.2;
      const precedesCol0 =
        next &&
        next.col === 0 &&
        next.y > rows[i].y &&
        next.y - rows[i].y <= Math.max(lineStep * 1.85, bodyH * 2.3) &&
        Math.abs(rows[i].x0 - next.x0) <= bodyH * 2.2;
      if (followsCol0 || (col2Count <= 2 && precedesCol0)) {
        rows[i].col = 0;
      }
    }
  }

  // Compute typical column left/right margins for indent & short-line detection.
  const colBounds = new Map<number, { left: number; right: number }>();
  for (const col of [0, 1, 2]) {
    let colRows = rows.filter((r) => r.col === col && r.x1 - r.x0 > bodyH * 6);
    if (!colRows.length) colRows = rows.filter((r) => r.col === col);
    if (!colRows.length) continue;
    const lefts = colRows.map((r) => r.x0).sort((a, b) => a - b);
    const rights = colRows.map((r) => r.x1).sort((a, b) => a - b);
    colBounds.set(col, {
      left: lefts[Math.floor(lefts.length * 0.15)],
      right: rights[Math.floor((rights.length - 1) * 0.88)],
    });
  }

  let seq = 0;
  const nextId = () => `p${pageNumber}-b${seq++}`;

  const flowEntries: FlowEntry[] = [];
  const pushEntry = (
    col: number,
    yStart: number,
    yEnd: number,
    block: MarkdownBlock,
  ) => {
    flowEntries.push({ col, yStart, yEnd, blocks: [block] });
  };

  // Detect Page 1 top Title & Author/Affiliation block above Abstract / Body.
  let startIdx = 0;
  if (pageNumber === 1 && rows.length) {
    const abstractIdx = rows.findIndex(
      (r) =>
        abstractLeadRe.test(r.text) ||
        /^(?:1\.?\s+|I\.\s+)?(?:introduction|引言|绪论)\b/i.test(r.text),
    );
    const headerLimit =
      abstractIdx > 0 ? Math.min(abstractIdx, 18) : Math.min(rows.length, 10);
    const maxTopH = Math.max(
      ...rows.slice(0, headerLimit).map((r) => r.maxH),
      bodyH,
    );
    const titleRows: LineRow[] = [];
    const metaRows: LineRow[] = [];
    const hasDocTitleRegion = rows
      .slice(0, headerLimit)
      .some((r) => inRegionLabel(r, regions, [11], 0.32, width, height));
    const hasMetaBelowTop =
      rows.length >= 2 &&
      rows
        .slice(1, Math.min(headerLimit + 2, rows.length))
        .some((r) => looksLikeMetaLine(r.text));
    const topDistinctTitle =
      rows[0].y / height < 0.28 &&
      (maxTopH >= bodyH * 1.12 ||
        hasDocTitleRegion ||
        (hasMetaBelowTop &&
          (maxTopH >= bodyH * 1.04 ||
            (bodyFace !== "" && !rows[0].fonts.has(bodyFace)) ||
            (rows[0].text === rows[0].text.toUpperCase() &&
              /[A-Z]{4}/.test(rows[0].text)))));
    if (topDistinctTitle) {
      let i = 0;
      // Skip small conference banner above title if any (e.g. "Preprint.", "Published as...")
      while (
        i < headerLimit &&
        rows[i].maxH < maxTopH * 0.78 &&
        !inRegionLabel(rows[i], regions, [11], 0.32, width, height) &&
        rows[i].y / height < 0.15
      ) {
        i++;
      }
      while (i < headerLimit) {
        const r = rows[i];
        const strongMetaSignal =
          /@|university|institute|college|laboratory|department|school of|google|meta|microsoft|openai|anthropic|deepmind|nvidia|correspondence|equal contribution|orcid|\b(?:inc\.|corp\.|lab|labs)\b/i.test(
            r.text,
          ) || /[¹²³⁴⁵⁶⁷⁸⁹∗*†‡]/.test(r.text);
        const isDocTitle =
          (r.maxH >= maxTopH * 0.84 && !strongMetaSignal) ||
          inRegionLabel(r, regions, [11], 0.35, width, height) ||
          (titleRows.length > 0 &&
            metaRows.length === 0 &&
            !strongMetaSignal &&
            Math.abs(r.maxH - titleRows[0].maxH) <= titleRows[0].maxH * 0.08 &&
            r.y - titleRows.at(-1)!.y <= titleRows[0].maxH * 1.65 &&
            titleRows.length < 4);
        if (isDocTitle && metaRows.length === 0) {
          titleRows.push(r);
          i++;
        } else if (
          titleRows.length > 0 &&
          (abstractIdx > 0 ? i < abstractIdx : looksLikeMetaLine(r.text))
        ) {
          metaRows.push(r);
          i++;
        } else {
          break;
        }
      }
      if (titleRows.length) {
        const titleText = joinPlacedLines(titleRows.map((r) => r.items));
        if (titleText.length >= 4) {
          pushEntry(
            0,
            Math.max(0, (titleRows[0].y - titleRows[0].maxH) / height),
            titleRows.at(-1)!.y / height,
            {
              id: nextId(),
              kind: "title",
              level: 1,
              page: 1,
              y: Math.max(0, (titleRows[0].y - titleRows[0].maxH) / height),
              col: 0,
              text: titleText,
            },
          );
          if (metaRows.length) {
            const metaJoined = metaRows.map((r) => r.text).join("\n");
            const metaLinked = enrichLinks(
              metaJoined,
              metaRows.flatMap((r) => r.items),
            );
            pushEntry(
              0,
              Math.max(0, (metaRows[0].y - metaRows[0].maxH) / height),
              metaRows.at(-1)!.y / height,
              {
                id: nextId(),
                kind: "meta",
                page: 1,
                y: Math.max(0, (metaRows[0].y - metaRows[0].maxH) / height),
                col: 0,
                text: metaLinked.text,
                ...(metaLinked.links ? { links: metaLinked.links } : {}),
                skipTranslate: true,
              },
            );
          }
          startIdx = i;
        }
      }
    }
  }

  // If a full post-References page contains substantial prose with zero bibliography
  // cues and no reference layout boxes (e.g. an Appendix whose cover heading was an
  // image or banner), recover out of `inReferences` cleanly so prose gets translated.
  if (state.inReferences && rows.length >= 6) {
    const hasRefBoxOnPage = regions.some(([id, sc]) => id === 10 && sc >= 0.5);
    const bibHits = rows.filter((r) => looksLikeBibEntry(r.text)).length;
    if (!hasRefBoxOnPage && bibHits === 0) {
      state.inReferences = false;
    }
  }

  // Group body rows into headings, paragraphs, and references.
  let activeLines: LineRow[] = [];
  let activeKind: "paragraph" | "reference" = state.inReferences
    ? "reference"
    : "paragraph";

  const flushActive = () => {
    if (!activeLines.length) return;
    const first = activeLines[0];
    const lastInCol =
      activeLines.filter((r) => r.col === first.col).at(-1) ??
      activeLines.at(-1)!;
    const text = joinPlacedLines(activeLines.map((r) => r.items));
    if (text) {
      const linked = enrichLinks(
        text,
        activeLines.flatMap((r) => r.items),
      );
      const yTop = Math.max(0, (first.y - first.maxH) / height);
      const yBot = Math.max(yTop, lastInCol.y / height);
      pushEntry(first.col, yTop, yBot, {
        id: nextId(),
        kind: activeKind,
        page: pageNumber,
        y: yTop,
        col: first.col,
        text: linked.text,
        ...(linked.links ? { links: linked.links } : {}),
        ...(activeKind === "reference" ? { skipTranslate: true } : {}),
      });
    }
    activeLines = [];
  };

  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i];
    const next = rows[i + 1];
    const bounds = colBounds.get(row.col) ?? {
      left: row.x0,
      right: width * 0.9,
    };
    const colWidth = Math.max(width * 0.35, bounds.right - bounds.left);

    // Inline "Abstract—Robots that search..." lead-in on Page 1
    const absMatch =
      !state.inReferences && pageNumber <= 2
        ? abstractLeadRe.exec(row.text)
        : null;
    if (absMatch && row.x0 - bounds.left < bodyH * 4) {
      flushActive();
      const label = absMatch[1].trim();
      const rest = absMatch[2].trim();
      pushEntry(
        row.col,
        Math.max(0, (row.y - row.maxH) / height),
        row.y / height,
        {
          id: nextId(),
          kind: "heading",
          level: 2,
          page: pageNumber,
          y: Math.max(0, (row.y - row.maxH) / height),
          col: row.col,
          text: label,
        },
      );
      if (rest) {
        activeKind = "paragraph";
        // Clone a synthetic row for the remaining abstract text on line 1
        activeLines = [
          {
            ...row,
            text: rest,
            items: [
              {
                ...row.items[0],
                item: { ...row.items[0].item, str: rest },
                w: row.x1 - row.x0,
                prefix: "",
              },
            ],
          },
        ];
      }
      continue;
    }

    // Check section headings (including References header)
    if (referenceHeadingRe.test(row.text)) {
      flushActive();
      state.inReferences = true;
      pushEntry(
        row.col,
        Math.max(0, (row.y - row.maxH) / height),
        row.y / height,
        {
          id: nextId(),
          kind: "heading",
          level: 2,
          page: pageNumber,
          y: Math.max(0, (row.y - row.maxH) / height),
          col: row.col,
          text: row.text,
        },
      );
      continue;
    }

    // Exit References mode cleanly when Appendix, Supplementary Material,
    // Checklist, Ethics Statement, or any clear post-References section starts.
    if (state.inReferences && !looksLikeBibEntry(row.text)) {
      const t = row.text.trim();
      const wordCount = (t.match(/\S+/g) || []).length;
      const endsWithSentence = /[.!?。！？]$/.test(t);
      const isTitleBox = inRegionLabel(row, regions, [0], 0.44, width, height);
      const isRefBox = inRegionLabel(row, regions, [10], 0.55, width, height);
      const hasHeadingTypography =
        row.maxH >= bodyH * 1.04 ||
        (bodyFace !== "" && !row.fonts.has(bodyFace));
      const explicitPostRef =
        matchesPostRefHeading(t) &&
        t.length <= 120 &&
        wordCount <= 14 &&
        !endsWithSentence &&
        (isTitleBox ||
          hasHeadingTypography ||
          namedPostRefHeadingRe.test(t) ||
          /^[A-Z]\.\d+/.test(t));
      const strongHeadingAfterRefs =
        !isRefBox &&
        (isTitleBox || row.maxH >= bodyH * 1.12) &&
        looksLikeHeading(
          row,
          next,
          bodyH,
          bodyFace,
          regions,
          width,
          height,
          colWidth,
        );
      if (explicitPostRef || strongHeadingAfterRefs) {
        flushActive();
        state.inReferences = false;
      }
    }

    const rowInRefRegion =
      state.inReferences ||
      (inRegionLabel(row, regions, [10], 0.65, width, height) &&
        (activeKind === "reference" ||
          looksLikeBibEntry(row.text) ||
          referenceItemStart.test(row.text)));

    if (
      !rowInRefRegion &&
      looksLikeHeading(
        row,
        next,
        bodyH,
        bodyFace,
        regions,
        width,
        height,
        colWidth,
      )
    ) {
      flushActive();
      // Merge wrapped 2-line headings if next row has identical heading font/size & tight spacing
      const headingRows = [row];
      while (
        i + 1 < rows.length &&
        rows[i + 1].col === row.col &&
        Math.abs(rows[i + 1].maxH - row.maxH) <= row.maxH * 0.08 &&
        rows[i + 1].y - rows[i].y <= row.maxH * 1.48 &&
        rows[i + 1].text.length <= 90 &&
        !matchesCanonicalHeading(rows[i + 1].text) &&
        !runInLeadParagraphRe.test(row.text + " " + rows[i + 1].text) &&
        (inRegionLabel(rows[i + 1], regions, [0], 0.42, width, height) ||
          ((row.maxH >= bodyH * 1.12 ||
            (bodyFace !== "" &&
              !row.fonts.has(bodyFace) &&
              !rows[i + 1].fonts.has(bodyFace))) &&
            !sentenceEndPunct.test(rows[i].text)))
      ) {
        headingRows.push(rows[++i]);
      }
      const text = joinPlacedLines(headingRows.map((r) => r.items));
      pushEntry(
        row.col,
        Math.max(0, (row.y - row.maxH) / height),
        headingRows.at(-1)!.y / height,
        {
          id: nextId(),
          kind: "heading",
          level: headingLevel(text),
          page: pageNumber,
          y: Math.max(0, (row.y - row.maxH) / height),
          col: row.col,
          text,
        },
      );
      continue;
    }

    // Check whether to start a new paragraph / reference entry
    const targetKind: "paragraph" | "reference" = rowInRefRegion
      ? "reference"
      : "paragraph";
    const prev = activeLines.at(-1);
    if (prev) {
      const colChanged = row.col !== prev.col;
      const dy = row.y - prev.y;
      const prevEnded = sentenceEndPunct.test(prev.text);
      const rowStartsLower = /^[a-z]/.test(row.text);
      const tallMathLine =
        prev.maxH > bodyH * 1.12 ||
        row.maxH > bodyH * 1.12 ||
        /[∑∏∫√∈≤≥≈≠±×÷α-ωΑ-Ω\u{1D400}-\u{1D7FF}]/u.test(prev.text + row.text);
      const effectiveStep = tallMathLine
        ? Math.max(lineStep, prev.maxH * 1.22, row.maxH * 1.22)
        : lineStep;
      // Do not split an unbroken mid-sentence paragraph just because inline tall math
      // (e.g. fractions, calligraphic sets, subscripts/superscripts) expands line spacing.
      const verticalBreak =
        !colChanged &&
        (prevEnded
          ? dy > Math.max(effectiveStep * 1.42, bodyH * 1.62)
          : dy > Math.max(effectiveStep * 1.85, bodyH * 2.35));
      const indented =
        targetKind === "paragraph" &&
        !colChanged &&
        row.x0 - bounds.left >= bodyH * 0.72 &&
        prev.x0 - bounds.left < bodyH * 0.55 &&
        (prevEnded || !rowStartsLower);
      const prevShortEnded =
        !colChanged && bounds.right - prev.x1 >= bodyH * 2.4 && prevEnded;
      const startsList =
        targetKind === "paragraph" &&
        listItemStart.test(row.text) &&
        (prevEnded ||
          listItemStart.test(activeLines[0].text) ||
          dy > lineStep * 1.12);
      const startsRef =
        targetKind === "reference" &&
        (referenceItemStart.test(row.text) ||
          (!colChanged && prev.x0 - row.x0 >= bodyH * 0.55 && prevEnded));
      const kindChanged = targetKind !== activeKind;

      // Cross-column continuation: keep paragraph unbroken when Column 1 ends mid-sentence
      // and Column 2 starts cleanly without indent, list bullet, or new-paragraph break.
      const colContinuable =
        colChanged &&
        prev.col === 1 &&
        row.col === 2 &&
        !kindChanged &&
        !prevEnded &&
        !listItemStart.test(row.text) &&
        !referenceItemStart.test(row.text) &&
        row.x0 - bounds.left < bodyH * 0.72;

      if (
        kindChanged ||
        (colChanged && !colContinuable) ||
        verticalBreak ||
        indented ||
        prevShortEnded ||
        startsList ||
        startsRef
      ) {
        flushActive();
      }
    }
    activeKind = targetKind;
    activeLines.push(row);
  }
  flushActive();

  // Pair visuals (figures / tables / display formulas) with captions cleanly.
  type PairedUnit = {
    col: number;
    yAnchor: number;
    blocks: MarkdownBlock[];
  };
  const units: PairedUnit[] = [];
  const usedCaptions = new Set<ClassifiedCaption>();
  let figSeq = 0;
  let tblSeq = 0;
  let eqSeq = 0;

  const sortedVisuals = [...classified.visuals].sort(
    (a, b) => a.col - b.col || a.box[1] - b.box[1] || a.box[0] - b.box[0],
  );

  // Two-pass caption matching:
  // Pass 1 pairs same-kind visuals with their closest adjacent caption.
  // Pass 2 pairs any remaining table/figure caption with an adjacent unpaired visual
  // (re-typing the visual to match the authoritative caption text when layout misclassified
  // a bordered table as an image or vice versa).
  const matchedByVis = new Map<number, ClassifiedCaption>();
  const proseIntervenes = (vBox: NormBox, cBox: NormBox, col: number) => {
    const yLo = Math.min(vBox[3], cBox[3]);
    const yHi = Math.max(vBox[1], cBox[1]);
    if (yHi - yLo < 0.015) return false;
    return flowEntries.some(
      (e) =>
        (col === 0 || e.col === 0 || e.col === col) &&
        e.yStart > yLo + 0.004 &&
        e.yEnd < yHi - 0.004,
    );
  };

  for (const pass of [1, 2] as const) {
    for (let vi = 0; vi < sortedVisuals.length; vi++) {
      const vis = sortedVisuals[vi];
      if (vis.kind === "formula" || matchedByVis.has(vi)) continue;
      let bestDist = Infinity;
      let bestCap: ClassifiedCaption | undefined;
      for (const cap of classified.captions) {
        if (usedCaptions.has(cap)) continue;
        if (pass === 1) {
          if (vis.kind === "table" && cap.kind !== "table") continue;
          if (vis.kind === "figure" && cap.kind === "table") continue;
        }
        const hOverlap =
          Math.min(vis.box[2], cap.box[2] + 0.09) -
          Math.max(vis.box[0], cap.box[0] - 0.09);
        if (hOverlap <= 0) continue;
        if (proseIntervenes(vis.box, cap.box, vis.col)) continue;

        const aboveDist = vis.box[1] - cap.box[3];
        const belowDist = cap.box[1] - vis.box[3];
        let dist = Infinity;
        if (cap.kind === "table") {
          // Table captions can sit above (most venues) OR below (some NeurIPS/ICLR templates)
          if (aboveDist >= -0.035 && aboveDist <= 0.16)
            dist = Math.abs(aboveDist);
          else if (belowDist >= -0.035 && belowDist <= 0.14)
            dist = Math.abs(belowDist) + 0.01;
        } else {
          if (belowDist >= -0.035 && belowDist <= 0.16)
            dist = Math.abs(belowDist);
          else if (aboveDist >= -0.035 && aboveDist <= 0.1)
            dist = Math.abs(aboveDist) + 0.02;
        }
        if (dist < bestDist) {
          bestDist = dist;
          bestCap = cap;
        }
      }
      if (bestCap) {
        usedCaptions.add(bestCap);
        matchedByVis.set(vi, bestCap);
      }
    }
  }

  for (let vi = 0; vi < sortedVisuals.length; vi++) {
    const vis = sortedVisuals[vi];
    const matchedCaption = matchedByVis.get(vi);
    const resolvedKind: "figure" | "table" | "formula" =
      vis.kind === "formula"
        ? "formula"
        : matchedCaption
          ? matchedCaption.kind === "table"
            ? "table"
            : "figure"
          : vis.kind;

    const asset =
      resolvedKind === "table"
        ? `p${pageNumber}-tbl-${++tblSeq}.png`
        : resolvedKind === "formula"
          ? `p${pageNumber}-eq-${++eqSeq}.png`
          : `p${pageNumber}-fig-${++figSeq}.png`;

    const visId = nextId();
    const visBlock: MarkdownBlock = {
      id: visId,
      kind: resolvedKind,
      page: pageNumber,
      y: vis.box[1],
      col: vis.col,
      text:
        vis.altText ||
        (resolvedKind === "table"
          ? `Table (Page ${pageNumber})`
          : resolvedKind === "formula"
            ? `Formula (Page ${pageNumber})`
            : `Figure (Page ${pageNumber})`),
      image: {
        asset,
        width: Math.max(1, Math.round((vis.box[2] - vis.box[0]) * width)),
        height: Math.max(1, Math.round((vis.box[3] - vis.box[1]) * height)),
        box: vis.box,
      },
      skipTranslate: true,
      ...(vis.formulaTag ? { formulaTag: vis.formulaTag } : {}),
    };

    if (matchedCaption) {
      const capRaw = joinPlacedLines(matchedCaption.lines);
      const capLinked = enrichLinks(capRaw, matchedCaption.lines.flat());
      const capBlock: MarkdownBlock = {
        id: nextId(),
        kind: "caption",
        page: pageNumber,
        y: matchedCaption.box[1],
        col: matchedCaption.col,
        text: capLinked.text,
        ...(capLinked.links ? { links: capLinked.links } : {}),
        captionFor: visId,
      };
      visBlock.text = capRaw.slice(0, 120);
      const captionAbove =
        resolvedKind === "table" || matchedCaption.box[1] < vis.box[1];
      units.push({
        col: vis.col,
        yAnchor: Math.min(vis.box[1], matchedCaption.box[1]),
        blocks: captionAbove ? [capBlock, visBlock] : [visBlock, capBlock],
      });
    } else {
      units.push({
        col: vis.col,
        yAnchor: vis.box[1],
        blocks: [visBlock],
      });
    }
  }

  // Keep any remaining unpaired captions so captions are never silently lost.
  for (const cap of classified.captions) {
    if (usedCaptions.has(cap)) continue;
    const capRaw = joinPlacedLines(cap.lines);
    if (!capRaw) continue;
    const capLinked = enrichLinks(capRaw, cap.lines.flat());
    units.push({
      col: cap.col,
      yAnchor: cap.box[1],
      blocks: [
        {
          id: nextId(),
          kind: "caption",
          page: pageNumber,
          y: cap.box[1],
          col: cap.col,
          text: capLinked.text,
          ...(capLinked.links ? { links: capLinked.links } : {}),
        },
      ],
    });
  }

  // Merge visual+caption units cleanly between paragraphs (never mid-sentence
  // and never jumping ahead of a preceding prose line like "where").
  const orderedEntries: FlowEntry[] = [...flowEntries];
  for (const unit of units.sort((a, b) => a.yAnchor - b.yAnchor)) {
    let insertAt = -1;
    for (let i = 0; i < orderedEntries.length; i++) {
      const entry = orderedEntries[i];
      const sameCol = unit.col === 0 || entry.col === unit.col;
      if (!sameCol) continue;
      // If the prose entry finishes above the visual's top, keep it strictly before the visual.
      if (entry.yEnd <= unit.yAnchor + 0.004) continue;
      if (entry.yStart >= unit.yAnchor - 0.002) {
        insertAt = i;
        break;
      }
    }
    if (insertAt < 0 && unit.col !== 0) {
      // Place after the last block in the same column if the visual sits at the bottom.
      for (let i = orderedEntries.length - 1; i >= 0; i--) {
        if (orderedEntries[i].col === unit.col) {
          insertAt = i + 1;
          break;
        }
      }
    }
    const flowItem: FlowEntry = {
      col: unit.col,
      yStart: unit.yAnchor,
      yEnd: unit.yAnchor,
      blocks: unit.blocks,
    };
    if (insertAt < 0) orderedEntries.push(flowItem);
    else orderedEntries.splice(insertAt, 0, flowItem);
  }

  // Absorb any residual standalone equation number "(4)" adjacent to a formula block
  // into that formula's `formulaTag` so orphan equation numbers never pollute prose.
  const rawPageBlocks = orderedEntries.flatMap((e) => e.blocks);
  const pageBlocks: MarkdownBlock[] = [];
  for (let i = 0; i < rawPageBlocks.length; i++) {
    const b = rawPageBlocks[i];
    if (b.kind === "paragraph" && equationTagOnlyRe.test(b.text.trim())) {
      const tagOnly =
        b.text
          .trim()
          .match(/\(\s*(?:[A-Z]\.)?\d+(?:\.\d+)*[a-z]?\s*\)$/)?.[0] ??
        b.text.trim();
      const prev = pageBlocks.at(-1);
      const next = rawPageBlocks[i + 1];
      if (prev?.kind === "formula" && Math.abs(prev.y - b.y) <= 0.08) {
        if (!prev.formulaTag) prev.formulaTag = tagOnly;
        continue;
      }
      if (next?.kind === "formula" && Math.abs(next.y - b.y) <= 0.08) {
        if (!next.formulaTag) next.formulaTag = tagOnly;
        continue;
      }
    }
    pageBlocks.push(b);
  }

  // Append page footnotes cleanly at the end of the page so they never split prose.
  for (const fn of classified.footnotes) {
    const fnRaw = joinPlacedLines(fn.lines);
    if (!fnRaw) continue;
    const fnLinked = enrichLinks(fnRaw, fn.lines.flat());
    pageBlocks.push({
      id: nextId(),
      kind: "footnote",
      page: pageNumber,
      y: fn.box[1],
      col: fn.col,
      text: fnLinked.text,
      ...(fnLinked.links ? { links: fnLinked.links } : {}),
    });
  }

  return pageBlocks;
}

// Stitch paragraphs that wrap naturally across a page break (even when a
// floating figure/table/footnote sits between them at the page boundary).
export function mergeDocumentPages(pages: MarkdownBlock[][]): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  for (const pageBlocks of pages) {
    if (!pageBlocks.length) continue;
    // Find the last paragraph of the previous page (ignoring trailing footnotes/figures/captions).
    let prevParaIdx = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      const b = out[i];
      if (
        b.kind === "footnote" ||
        b.kind === "figure" ||
        b.kind === "table" ||
        b.kind === "caption"
      )
        continue;
      if (b.kind === "paragraph") prevParaIdx = i;
      break;
    }

    // Find the first prose block of the new page (skipping top-of-page floating figures/tables).
    let nextProseIdx = -1;
    for (let i = 0; i < pageBlocks.length; i++) {
      const b = pageBlocks[i];
      if (b.kind === "figure" || b.kind === "table" || b.kind === "caption")
        continue;
      if (b.kind === "paragraph") nextProseIdx = i;
      break;
    }

    let consumedNext = false;
    if (prevParaIdx >= 0 && nextProseIdx >= 0) {
      const prev = out[prevParaIdx];
      const next = pageBlocks[nextProseIdx];
      const startsContinuation =
        !listItemStart.test(next.text) &&
        (/^[a-z]/.test(next.text) ||
          (/^[\u4e00-\u9fff]/.test(next.text) &&
            !terminalPunct.test(prev.text)));
      if (!terminalPunct.test(prev.text) && startsContinuation) {
        const joined = joinSegments(
          prev.text,
          next.text,
          prev.text + "\n" + next.text,
        );
        const mergedLinks =
          prev.links || next.links
            ? [...(prev.links || []), ...(next.links || [])]
            : undefined;
        out[prevParaIdx] = {
          ...prev,
          text: joined,
          endPage: next.endPage ?? next.page,
          ...(mergedLinks ? { links: mergedLinks } : {}),
        };
        consumedNext = true;
      }
    }

    for (let i = 0; i < pageBlocks.length; i++) {
      if (consumedNext && i === nextProseIdx) continue;
      out.push(pageBlocks[i]);
    }
  }
  return out;
}

export function serializeMarkdown(
  doc: FullTextDocument,
  mode: MarkdownExportMode,
  imagePrefix = "images/",
): string {
  const parts: string[] = [];
  const push = (s: string) => {
    const trimmed = s.trim();
    if (trimmed) parts.push(trimmed);
  };

  for (const block of doc.blocks) {
    if (block.omitted) continue;
    const orig = stripInternalLinksForExport(block.text.trim());
    const trans = stripInternalLinksForExport((block.translation || "").trim());

    if (
      block.kind === "figure" ||
      block.kind === "table" ||
      block.kind === "formula"
    ) {
      if (block.kind === "formula" && block.formulaLatex?.trim()) {
        push(`$$\n${block.formulaLatex.trim()}\n$$`);
        continue;
      }
      if (!block.image) continue;
      const alt = orig.replace(/[[\]\r\n]+/g, " ").slice(0, 120) || block.kind;
      push(`![${alt}](${imagePrefix}${block.image.asset})`);
      continue;
    }

    if (block.kind === "title") {
      if (mode === "original" || !trans) push(`# ${orig}`);
      else if (mode === "translated") push(`# ${trans}`);
      else push(`# ${orig}\n\n# ${trans}`);
      continue;
    }

    if (block.kind === "meta") {
      push(
        orig
          .split("\n")
          .map((line) => `*${line.trim()}*`)
          .join("  \n"),
      );
      continue;
    }

    if (block.kind === "heading") {
      const hashes = "#".repeat(Math.min(4, Math.max(2, block.level ?? 2)));
      if (mode === "original" || !trans) push(`${hashes} ${orig}`);
      else if (mode === "translated") push(`${hashes} ${trans}`);
      else push(`${hashes} ${orig}\n\n${hashes} ${trans}`);
      continue;
    }

    if (block.kind === "caption") {
      if (mode === "original" || !trans) push(`*${orig}*`);
      else if (mode === "translated") push(`*${trans}*`);
      else push(`*${orig}*\n\n*${trans}*`);
      continue;
    }

    if (block.kind === "footnote") {
      if (mode === "original" || !trans)
        push(`> **Footnote (p.${block.page}):** ${orig}`);
      else if (mode === "translated")
        push(`> **脚注（第 ${block.page} 页）：** ${trans}`);
      else push(`> **Footnote (p.${block.page}):** ${orig}\n>\n> ${trans}`);
      continue;
    }

    if (block.kind === "reference") {
      push(`- ${orig}`);
      continue;
    }

    // Regular paragraph
    if (mode === "original" || !trans) push(orig);
    else if (mode === "translated") push(trans);
    else push(`${orig}\n\n${trans}`);
  }

  return parts.join("\n\n") + "\n";
}

export const SKIP_TRANSLATION_MARKER = "[[SKIP]]";

export function isModelSkipResponse(text: string): boolean {
  return /^\s*\[\[SKIP\]\]\s*$/i.test(text);
}

/**
 * Guardrail ensuring the LLM can only skip genuine boilerplate candidates
 * (footnotes that turn out to be manuscript/funding/affiliation/copyright footers,
 * or non-title/non-caption headers, footers, and venue banners) and can never
 * accidentally skip titles, captions, or long narrative body paragraphs.
 */
export function canAcceptModelSkip(block: MarkdownBlock): boolean {
  if (
    block.kind === "title" ||
    block.kind === "caption" ||
    block.kind === "figure" ||
    block.kind === "table" ||
    block.kind === "formula" ||
    block.kind === "reference"
  ) {
    return false;
  }
  if (block.kind === "footnote") return true;
  const text = block.text.trim();
  if (!text) return true;
  if (text.length <= 1600) return true;
  return /(?:manuscript\s+received|this\s+work\s+was\s+supported|the\s+authors?\s+(?:are|is)\s+with|corresponding\s+author|©|copyright|all\s+rights\s+reserved|permission\s+to\s+make|digital\s+object\s+identifier|proceedings\s+of|transactions\s+on|preprint|published\s+as|under\s+review|issn|isbn|doi[:\s]|收稿日期|基金项目|作者简介|通信作者|通讯作者)/i.test(
    text,
  );
}

export function isStructurallyNonTranslatable(block: MarkdownBlock): boolean {
  return (
    block.kind === "meta" ||
    block.kind === "figure" ||
    block.kind === "table" ||
    block.kind === "formula" ||
    block.kind === "reference"
  );
}

export function translatableBlocks(blocks: MarkdownBlock[]): MarkdownBlock[] {
  return blocks.filter(
    (b) =>
      !b.omitted &&
      !b.skipTranslate &&
      b.kind !== "figure" &&
      b.kind !== "table" &&
      b.kind !== "formula" &&
      b.text.trim().length > 0,
  );
}

// Group untranslated blocks into context-preserving batches, prioritizing
// blocks at or after `priorityPage` so the user's current page streams first.
export function packTranslationBatches(
  blocks: MarkdownBlock[],
  priorityPage: number,
  maxChars = 2200,
  maxItems = 6,
): MarkdownBlock[][] {
  const todo = translatableBlocks(blocks).filter((b) => !b.translation?.trim());
  if (!todo.length) return [];

  // Preserve natural document reading order while translating blocks at or after
  // `priorityPage` first so the user's visible page streams immediately.
  const near = todo.filter((b) => b.page >= priorityPage);
  const earlier = todo.filter((b) => b.page < priorityPage);
  const ordered = [...near, ...earlier];

  const batches: MarkdownBlock[][] = [];
  let current: MarkdownBlock[] = [];
  let chars = 0;
  for (const block of ordered) {
    const len = block.text.length + 32;
    if (
      current.length > 0 &&
      (current.length >= maxItems || chars + len > maxChars)
    ) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(block);
    chars += len;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function formatTranslationBatch(blocks: MarkdownBlock[]): string {
  return blocks.map((b) => `[[B:${b.id}]]\n${b.text.trim()}`).join("\n\n");
}

// Incrementally parses streamed LLM text containing `[[B:id]]` block markers.
// Works cleanly even when a marker is split across SSE chunks.
export function parseTranslationBatchStream(
  raw: string,
  expectedIds: string[],
): Record<string, string> {
  const result: Record<string, string> = {};
  const allowed = new Set(expectedIds);
  const markerRe = /\[\[B:([A-Za-z0-9_-]+)\]\]/g;
  const hits: { id: string; start: number; bodyStart: number }[] = [];
  for (const m of raw.matchAll(markerRe)) {
    const id = m[1];
    if (!allowed.has(id)) continue;
    hits.push({
      id,
      start: m.index!,
      bodyStart: m.index! + m[0].length,
    });
  }
  if (!hits.length) {
    if (
      expectedIds.length === 1 &&
      raw.trim() &&
      !raw.trim().startsWith("[[B:")
    ) {
      result[expectedIds[0]] = raw.trim();
    }
    return result;
  }
  for (let i = 0; i < hits.length; i++) {
    const cur = hits[i];
    const nextStart = i + 1 < hits.length ? hits[i + 1].start : raw.length;
    let body = raw.slice(cur.bodyStart, nextStart);
    // Strip trailing partial marker like "[[B:p1" while streaming.
    if (i === hits.length - 1) {
      body = body.replace(/\[\[B?:?[A-Za-z0-9_-]*\]?$/, "");
    }
    const clean = body.trim();
    if (clean) result[cur.id] = clean;
  }
  return result;
}
