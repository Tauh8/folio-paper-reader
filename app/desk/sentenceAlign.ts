import type { MarkdownBlock } from "./pdfMarkdown";

export type TextSpan = {
  start: number;
  end: number;
  text: string;
};

export type SentenceAlignment = {
  blockId: string;
  page: number;
  origRange: [number, number];
  transRange: [number, number] | null;
  origText: string;
  transText: string;
  source: "pdf" | "markdown";
};

const EN_ABBREV_RE =
  /(?:^|[\s(])(?:Fig|Figs|Figure|Tab|Table|Eq|Eqs|Sec|Secs|Section|Alg|Thm|Prop|Def|Ref|Refs|No|Vol|pp|vs|etc|al|e\.g|i\.e|Dr|Mr|Mrs|Ms|Prof|Inc|Ltd|Co|Jr|Sr|St|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|[A-Z])\.$/;

function isDecimalDot(text: string, idx: number): boolean {
  return (
    idx > 0 &&
    idx + 1 < text.length &&
    /\d/.test(text[idx - 1]) &&
    /\d/.test(text[idx + 1])
  );
}

function mathSkipIndex(text: string, i: number): number {
  if (text[i] === "$" && (i === 0 || text[i - 1] !== "\\")) {
    if (text[i + 1] === "$") {
      const end = text.indexOf("$$", i + 2);
      if (end > i + 2) return end + 2;
    } else {
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\n") break;
        if (text[j] === "$" && text[j - 1] !== "\\") return j + 1;
      }
    }
  }
  if (text[i] === "\\" && text[i + 1] === "(") {
    const end = text.indexOf("\\)", i + 2);
    if (end > i + 2) return end + 2;
  }
  if (text[i] === "\\" && text[i + 1] === "[") {
    const end = text.indexOf("\\]", i + 2);
    if (end > i + 2) return end + 2;
  }
  return -1;
}

/**
 * Split English/Latin academic prose into sentence spans with exact [start, end] offsets.
 */
export function splitEnglishSentences(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  if (!text) return spans;
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const afterMath = mathSkipIndex(text, i);
    if (afterMath > i) {
      i = afterMath;
      continue;
    }
    const ch = text[i];
    if (ch === "." || ch === "!" || ch === "?") {
      if (ch === "." && isDecimalDot(text, i)) {
        i++;
        continue;
      }
      // Consume ellipsis or repeated punctuation
      let end = i + 1;
      while (
        end < text.length &&
        (text[end] === "." || text[end] === "!" || text[end] === "?")
      ) {
        end++;
      }
      // Consume closing quotes/parens/brackets immediately attached
      while (end < text.length && /["'”’)\]]/.test(text[end])) {
        end++;
      }
      const nextCh = text[end];
      const atBoundary = end >= text.length || /\s/.test(nextCh);
      const prefix = text.slice(start, i + 1);
      const isAbbrev = ch === "." && end - i === 1 && EN_ABBREV_RE.test(prefix);
      if (atBoundary && !isAbbrev) {
        const raw = text.slice(start, end);
        const lead = raw.length - raw.trimStart().length;
        const trimEnd = raw.trimEnd().length;
        if (trimEnd > lead) {
          spans.push({
            start: start + lead,
            end: start + trimEnd,
            text: raw.slice(lead, trimEnd),
          });
        }
        start = end;
        while (start < text.length && /\s/.test(text[start])) start++;
        i = start;
        continue;
      }
      i = end;
      continue;
    }
    i++;
  }
  if (start < text.length) {
    const raw = text.slice(start);
    const lead = raw.length - raw.trimStart().length;
    const trimEnd = raw.trimEnd().length;
    if (trimEnd > lead) {
      spans.push({
        start: start + lead,
        end: start + trimEnd,
        text: raw.slice(lead, trimEnd),
      });
    }
  }
  return spans;
}

/**
 * Split CJK or mixed translated academic prose into sentence spans with exact [start, end] offsets.
 */
export function splitTranslatedSentences(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  if (!text) return spans;
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const afterMath = mathSkipIndex(text, i);
    if (afterMath > i) {
      i = afterMath;
      continue;
    }
    const ch = text[i];
    const isCjkEnd = ch === "。" || ch === "！" || ch === "？";
    const isAsciiEnd = ch === "." || ch === "!" || ch === "?";
    if (isCjkEnd || isAsciiEnd) {
      if (ch === "." && isDecimalDot(text, i)) {
        i++;
        continue;
      }
      let end = i + 1;
      while (
        end < text.length &&
        (text[end] === "。" ||
          text[end] === "！" ||
          text[end] === "？" ||
          text[end] === "." ||
          text[end] === "!" ||
          text[end] === "?")
      ) {
        end++;
      }
      while (end < text.length && /[”’"'」）\]】》]/.test(text[end])) {
        end++;
      }
      const nextCh = text[end];
      const prefix = text.slice(start, i + 1);
      const isAbbrev = ch === "." && end - i === 1 && EN_ABBREV_RE.test(prefix);
      const validBoundary =
        isCjkEnd ||
        (!isAbbrev &&
          (end >= text.length || /\s|[\u4e00-\u9fff]/.test(nextCh)));
      if (validBoundary) {
        const raw = text.slice(start, end);
        const lead = raw.length - raw.trimStart().length;
        const trimEnd = raw.trimEnd().length;
        if (trimEnd > lead) {
          spans.push({
            start: start + lead,
            end: start + trimEnd,
            text: raw.slice(lead, trimEnd),
          });
        }
        start = end;
        while (start < text.length && /\s/.test(text[start])) start++;
        i = start;
        continue;
      }
      i = end;
      continue;
    }
    i++;
  }
  if (start < text.length) {
    const raw = text.slice(start);
    const lead = raw.length - raw.trimStart().length;
    const trimEnd = raw.trimEnd().length;
    if (trimEnd > lead) {
      spans.push({
        start: start + lead,
        end: start + trimEnd,
        text: raw.slice(lead, trimEnd),
      });
    }
  }
  return spans;
}

/**
 * Normalize text while maintaining a character-index map back to the original string.
 * Handles PDF soft hyphens ("build- ings" -> "buildings") and whitespace differences.
 */
function foldWithMap(raw: string): { folded: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    // Skip hyphenation breaks like "build- ings" or "build-\nings"
    if (
      (ch === "-" || ch === "\u00ad") &&
      i > 0 &&
      /[A-Za-z]/.test(raw[i - 1])
    ) {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j++;
      if (j < raw.length && /[a-z]/.test(raw[j])) {
        i = j - 1;
        continue;
      }
    }
    const lower = ch.toLowerCase();
    if (/[\p{L}\p{N}]/u.test(lower)) {
      chars.push(lower);
      map.push(i);
    }
  }
  return { folded: chars.join(""), map };
}

function tokenize(text: string): string[] {
  return (
    text
      .replace(/([A-Za-z])-\s+([a-z])/g, "$1$2")
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu) ?? []
  );
}

/**
 * Extract language-invariant anchor tokens shared between English and Chinese translations:
 * citation lists like "[24, 19, 17]", figure/table/eq numbers, percentages, multi-digit numbers, and proper acronyms.
 */
export function extractAnchors(text: string): string[] {
  const anchors = new Set<string>();
  // Bracket citations: [24, 19, 17] -> canonical "cite:17,19,24" + individual "c:24"
  for (const m of text.matchAll(/\[\s*(\d+(?:\s*[,–-]\s*\d+)*)\s*\]/g)) {
    const nums = m[1].match(/\d+/g);
    if (nums && nums.length) {
      anchors.add("cite:" + nums.join(","));
      for (const n of nums) anchors.add("c:" + n);
    }
  }
  // Figure / Table / Equation / Section references across EN & ZH
  for (const m of text.matchAll(/(?:Fig(?:ure)?\.?|图)\s*(\d+[a-z]?)/gi)) {
    anchors.add("fig:" + m[1].toLowerCase());
  }
  for (const m of text.matchAll(/(?:Tab(?:le)?\.?|表)\s*(\d+[a-z]?)/gi)) {
    anchors.add("tab:" + m[1].toLowerCase());
  }
  for (const m of text.matchAll(
    /(?:Eq(?:uation)?\.?|式|公式)\s*\(?(\d+[a-z]?)\)?/gi,
  )) {
    anchors.add("eq:" + m[1].toLowerCase());
  }
  // Decimal numbers / percentages (very distinctive!)
  for (const m of text.matchAll(/\b\d+\.\d+%?|\b\d+%/g)) {
    anchors.add("num:" + m[0]);
  }
  // Distinctive acronyms / model names (2+ uppercase letters or mixed CamelCase like Wi-Fi, VLM, PPO, TurtleBot)
  for (const m of text.matchAll(
    /\b(?:[A-Z]{2,}[A-Za-z0-9-]*|[A-Z][a-z]+[A-Z][A-Za-z0-9-]*)\b/g,
  )) {
    const token = m[0].toLowerCase().replace(/[^a-z0-9]/g, "");
    if (token.length >= 2) anchors.add("acr:" + token);
  }
  return Array.from(anchors);
}

function anchorOverlapScore(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let score = 0;
  for (const item of a) {
    if (!setB.has(item)) continue;
    if (item.startsWith("cite:")) score += 4.5;
    else if (
      item.startsWith("fig:") ||
      item.startsWith("tab:") ||
      item.startsWith("eq:")
    )
      score += 3.5;
    else if (item.startsWith("num:")) score += 3.0;
    else if (item.startsWith("c:")) score += 1.6;
    else score += 1.2;
  }
  return score;
}

/**
 * Locate the character range [start, end] in `haystack` that best matches `needle`.
 */
export function locateSubstringRange(
  haystack: string,
  needle: string,
): { range: [number, number]; score: number } | null {
  const cleanNeedle = needle.trim();
  if (!haystack || !cleanNeedle) return null;

  const h = foldWithMap(haystack);
  const n = foldWithMap(cleanNeedle);
  if (!n.folded || !h.folded) return null;

  // 1. Exact folded substring match
  const exactIdx = h.folded.indexOf(n.folded);
  if (exactIdx >= 0) {
    const start = h.map[exactIdx];
    const lastIdx = Math.min(h.map.length - 1, exactIdx + n.folded.length - 1);
    let end = h.map[lastIdx] + 1;
    // Include trailing punctuation if needle ended with it
    while (
      end < haystack.length &&
      /[.\])"'”’]/.test(haystack[end]) &&
      end - start < cleanNeedle.length + 4
    ) {
      end++;
    }
    return { range: [start, end], score: 1.0 };
  }

  // 2. Prefix + suffix anchor match (handles minor OCR/hyphen/citation glitches in long selections)
  if (n.folded.length >= 24) {
    const headLen = Math.min(24, Math.floor(n.folded.length * 0.4));
    const tailLen = Math.min(24, Math.floor(n.folded.length * 0.4));
    const headIdx = h.folded.indexOf(n.folded.slice(0, headLen));
    const tailIdx = h.folded.indexOf(
      n.folded.slice(n.folded.length - tailLen),
      headIdx >= 0 ? headIdx : 0,
    );
    if (
      headIdx >= 0 &&
      tailIdx >= headIdx &&
      tailIdx - headIdx <= n.folded.length * 1.45
    ) {
      const start = h.map[headIdx];
      const end = h.map[Math.min(h.map.length - 1, tailIdx + tailLen - 1)] + 1;
      return { range: [start, end], score: 0.92 };
    }
    if (headIdx >= 0) {
      const start = h.map[headIdx];
      const end =
        h.map[Math.min(h.map.length - 1, headIdx + n.folded.length - 1)] + 1;
      return { range: [start, end], score: 0.78 };
    }
  }

  // 3. Sentence-level token recall fallback
  const needleTokens = tokenize(cleanNeedle);
  if (!needleTokens.length) return null;
  const sentences = splitEnglishSentences(haystack);
  if (!sentences.length) return null;

  const needleSet = new Set(needleTokens);
  let bestSpan: TextSpan | null = null;
  let bestScore = 0;
  for (let i = 0; i < sentences.length; i++) {
    // Evaluate single sentence and 2-sentence windows
    for (let j = i; j < Math.min(sentences.length, i + 2); j++) {
      const winText = haystack.slice(sentences[i].start, sentences[j].end);
      const winSet = new Set(tokenize(winText));
      let hits = 0;
      for (const tok of needleSet) {
        if (winSet.has(tok)) hits++;
      }
      const recall = hits / needleSet.size;
      const precision = winSet.size ? hits / winSet.size : 0;
      const f1 =
        recall + precision > 0
          ? (2 * recall * precision) / (recall + precision)
          : 0;
      const combined = recall * 0.65 + f1 * 0.35;
      if (combined > bestScore) {
        bestScore = combined;
        bestSpan = {
          start: sentences[i].start,
          end: sentences[j].end,
          text: winText,
        };
      }
    }
  }
  if (bestSpan && bestScore >= 0.42) {
    return { range: [bestSpan.start, bestSpan.end], score: bestScore * 0.85 };
  }
  return null;
}

/**
 * Find the best matching MarkdownBlock for a PDF selection on `page`.
 */
export function findMatchingBlock(
  blocks: MarkdownBlock[],
  page: number,
  selectedText: string,
  yHint?: number,
): { block: MarkdownBlock; origRange: [number, number]; score: number } | null {
  const needle = selectedText.trim();
  if (!blocks.length || !needle) return null;

  const textBlocks = blocks.filter(
    (b) =>
      !b.omitted &&
      b.text &&
      b.kind !== "figure" &&
      b.kind !== "table" &&
      b.kind !== "formula",
  );
  if (!textBlocks.length) return null;

  const onPage = textBlocks.filter((b) => {
    const end = b.endPage ?? b.page;
    return page >= b.page && page <= end;
  });
  const nearby = textBlocks.filter(
    (b) =>
      Math.abs(b.page - page) <= 1 ||
      Math.abs((b.endPage ?? b.page) - page) <= 1,
  );
  const candidates = onPage.length
    ? onPage
    : nearby.length
      ? nearby
      : textBlocks;

  let best: {
    block: MarkdownBlock;
    origRange: [number, number];
    score: number;
  } | null = null;
  for (const b of candidates) {
    const hit = locateSubstringRange(b.text, needle);
    if (!hit) continue;
    let score = hit.score;
    const inPage = page >= b.page && page <= (b.endPage ?? b.page);
    if (inPage) score += 0.15;
    if (yHint !== undefined && Number.isFinite(yHint) && inPage) {
      const dist = Math.abs(b.y - yHint);
      score += Math.max(0, 0.08 * (1 - dist));
    }
    if (!best || score > best.score) {
      best = { block: b, origRange: hit.range, score };
    }
  }

  // If still not found on `onPage`, expand to `nearby` once (handles cross-page stitching)
  if (!best && candidates === onPage && nearby.length > onPage.length) {
    for (const b of nearby) {
      if (onPage.includes(b)) continue;
      const hit = locateSubstringRange(b.text, needle);
      if (hit && (!best || hit.score > best.score)) {
        best = { block: b, origRange: hit.range, score: hit.score };
      }
    }
  }
  return best;
}

/**
 * Align a source character range [origStart, origEnd] in `sourceText` to the
 * corresponding sentence(s) in `translatedText`.
 */
export function alignRangeToTranslation(
  sourceText: string,
  translatedText: string,
  origRange: [number, number],
): {
  origSentenceRange: [number, number];
  transRange: [number, number] | null;
} {
  const srcSents = splitEnglishSentences(sourceText);
  if (!srcSents.length) {
    return {
      origSentenceRange: origRange,
      transRange: translatedText ? [0, translatedText.length] : null,
    };
  }

  // Find source sentences overlapping origRange
  let sFirst = -1;
  let sLast = -1;
  for (let i = 0; i < srcSents.length; i++) {
    const s = srcSents[i];
    const overlap =
      Math.min(s.end, origRange[1]) - Math.max(s.start, origRange[0]);
    if (overlap > 0) {
      // Ignore tiny incidental 1-3 char boundary overlap if another sentence has substantial overlap
      const frac =
        overlap /
        Math.max(1, Math.min(s.end - s.start, origRange[1] - origRange[0]));
      if (overlap >= 4 || frac >= 0.25 || sFirst === -1) {
        if (sFirst === -1) sFirst = i;
        sLast = i;
      }
    }
  }
  if (sFirst === -1) {
    sFirst = 0;
    sLast = 0;
  }

  const origSentenceRange: [number, number] = [
    srcSents[sFirst].start,
    srcSents[sLast].end,
  ];
  if (!translatedText.trim()) {
    return { origSentenceRange, transRange: null };
  }

  const trSents = splitTranslatedSentences(translatedText);
  if (!trSents.length) {
    return { origSentenceRange, transRange: [0, translatedText.length] };
  }
  if (trSents.length === 1) {
    return {
      origSentenceRange,
      transRange: [trSents[0].start, trSents[0].end],
    };
  }

  const srcLen = Math.max(1, sourceText.length);
  const srcRatioStart = srcSents[sFirst].start / srcLen;
  const srcRatioEnd = srcSents[sLast].end / srcLen;
  const srcMidRatio = (srcRatioStart + srcRatioEnd) / 2;
  const targetWindowCount = Math.max(
    1,
    Math.round(((sLast - sFirst + 1) / srcSents.length) * trSents.length),
  );

  // Extract invariant anchors from the selected source sentence(s)
  const selectedOrigText = sourceText.slice(
    origSentenceRange[0],
    origSentenceRange[1],
  );
  const srcAnchors = extractAnchors(selectedOrigText);
  const trAnchors = trSents.map((s) => extractAnchors(s.text));

  const trLen = Math.max(1, translatedText.length);
  const sameCount = srcSents.length === trSents.length;

  let bestRange: [number, number] = [trSents[0].start, trSents[0].end];
  let bestScore = -Infinity;

  const maxSpan = Math.min(
    trSents.length,
    Math.max(targetWindowCount + 1, sLast - sFirst + 2),
  );
  const minSpan = Math.max(1, targetWindowCount - 1);

  for (let i = 0; i < trSents.length; i++) {
    for (
      let len = minSpan;
      len <= maxSpan && i + len <= trSents.length;
      len++
    ) {
      const j = i + len - 1;
      const trStartRatio = trSents[i].start / trLen;
      const trEndRatio = trSents[j].end / trLen;
      const trMidRatio = (trStartRatio + trEndRatio) / 2;

      // 1. Positional proximity score (0..3)
      const midDist = Math.abs(trMidRatio - srcMidRatio);
      const startDist = Math.abs(trStartRatio - srcRatioStart);
      const endDist = Math.abs(trEndRatio - srcRatioEnd);
      let score = 3.0 - (midDist * 3.8 + startDist * 1.4 + endDist * 1.4);

      // 2. Exact 1:1 sentence index match bonus when paragraph sentence counts match
      if (sameCount && i === sFirst && j === sLast) {
        score += 2.2;
      }

      // 3. Length-span closeness penalty
      score -= Math.abs(len - targetWindowCount) * 0.55;

      // 4. Language-invariant anchor match (citations, figure refs, decimals, acronyms)
      if (srcAnchors.length) {
        const winAnchors = Array.from(
          new Set(trAnchors.slice(i, j + 1).flat()),
        );
        const anchorScore = anchorOverlapScore(srcAnchors, winAnchors);
        // Penalize extra sentences in the window that don't add anchor matches
        score +=
          anchorScore -
          (len > targetWindowCount && anchorScore === 0 ? 0.5 : 0);
      }

      if (score > bestScore) {
        bestScore = score;
        bestRange = [trSents[i].start, trSents[j].end];
      }
    }
  }

  return { origSentenceRange, transRange: bestRange };
}

/**
 * Full pipeline: align a PDF selection on `page` to the exact block & translated sentence.
 */
export function alignPdfSelectionToBlocks(
  blocks: MarkdownBlock[],
  page: number,
  selectedText: string,
  yHint?: number,
): SentenceAlignment | null {
  const match = findMatchingBlock(blocks, page, selectedText, yHint);
  if (!match) return null;
  const { block, origRange } = match;
  const { origSentenceRange, transRange } = alignRangeToTranslation(
    block.text,
    block.translation ?? "",
    origRange,
  );
  return {
    blockId: block.id,
    page: block.page,
    origRange: origSentenceRange,
    transRange,
    origText: block.text.slice(origSentenceRange[0], origSentenceRange[1]),
    transText:
      transRange && block.translation
        ? block.translation.slice(transRange[0], transRange[1])
        : "",
    source: "pdf",
  };
}

/**
 * Reverse alignment: given a selected character range `[start, end]` inside `block.translation`
 * (or `block.text`), find the matching sentence span in both languages so highlighting text in
 * the Markdown pane can locate & focus the corresponding original text in the PDF.
 */
export function alignMarkdownSelectionToBlock(
  block: MarkdownBlock,
  selectionRange: [number, number],
  inTranslation: boolean,
): SentenceAlignment | null {
  if (!block.text) return null;
  const rawStart = Math.min(selectionRange[0], selectionRange[1]);
  const rawEnd = Math.max(selectionRange[0], selectionRange[1]);

  if (!inTranslation || !block.translation) {
    const srcLen = block.text.length;
    const selStart = Math.max(0, Math.min(srcLen, rawStart));
    const selEnd = Math.max(selStart, Math.min(srcLen, rawEnd));
    const srcSents = splitEnglishSentences(block.text);
    if (!srcSents.length) return null;

    let sFirst = -1;
    let sLast = -1;
    if (selEnd > selStart) {
      for (let i = 0; i < srcSents.length; i++) {
        const s = srcSents[i];
        const overlap = Math.min(s.end, selEnd) - Math.max(s.start, selStart);
        if (overlap > 0) {
          const frac =
            overlap / Math.max(1, Math.min(s.end - s.start, selEnd - selStart));
          if (overlap >= 4 || frac >= 0.25 || sFirst === -1) {
            if (sFirst === -1) sFirst = i;
            sLast = i;
          }
        }
      }
    }
    if (sFirst === -1) {
      const idx = srcSents.findIndex(
        (s) => selStart >= s.start && selStart <= s.end,
      );
      sFirst = idx >= 0 ? idx : 0;
      sLast = sFirst;
    }

    const origSpan: [number, number] = [
      srcSents[sFirst].start,
      srcSents[sLast].end,
    ];
    const { origSentenceRange, transRange } = alignRangeToTranslation(
      block.text,
      block.translation ?? "",
      origSpan,
    );
    return {
      blockId: block.id,
      page: block.page,
      origRange: origSentenceRange,
      transRange,
      origText: block.text.slice(origSentenceRange[0], origSentenceRange[1]),
      transText:
        transRange && block.translation
          ? block.translation.slice(transRange[0], transRange[1])
          : "",
      source: "markdown",
    };
  }

  const trLen = block.translation.length;
  const selStart = Math.max(0, Math.min(trLen, rawStart));
  const selEnd = Math.max(selStart, Math.min(trLen, rawEnd));
  const trSents = splitTranslatedSentences(block.translation);
  if (!trSents.length) return null;

  let tFirst = -1;
  let tLast = -1;
  if (selEnd > selStart) {
    for (let i = 0; i < trSents.length; i++) {
      const s = trSents[i];
      const overlap = Math.min(s.end, selEnd) - Math.max(s.start, selStart);
      if (overlap > 0) {
        const frac =
          overlap / Math.max(1, Math.min(s.end - s.start, selEnd - selStart));
        if (overlap >= 3 || frac >= 0.25 || tFirst === -1) {
          if (tFirst === -1) tFirst = i;
          tLast = i;
        }
      }
    }
  }
  if (tFirst === -1) {
    const idx = trSents.findIndex(
      (s) => selStart >= s.start && selStart <= s.end,
    );
    tFirst = idx >= 0 ? idx : 0;
    tLast = tFirst;
  }

  const transRange: [number, number] = [
    trSents[tFirst].start,
    trSents[tLast].end,
  ];
  const chosenTrText = block.translation.slice(transRange[0], transRange[1]);

  const srcSents = splitEnglishSentences(block.text);
  if (!srcSents.length) {
    return {
      blockId: block.id,
      page: block.page,
      origRange: [0, block.text.length],
      transRange,
      origText: block.text,
      transText: chosenTrText,
      source: "markdown",
    };
  }
  if (srcSents.length === 1) {
    return {
      blockId: block.id,
      page: block.page,
      origRange: [srcSents[0].start, srcSents[0].end],
      transRange,
      origText: srcSents[0].text,
      transText: chosenTrText,
      source: "markdown",
    };
  }

  const safeTrLen = Math.max(1, trLen);
  const srcLen = Math.max(1, block.text.length);
  const trRatioStart = transRange[0] / safeTrLen;
  const trRatioEnd = transRange[1] / safeTrLen;
  const trMidRatio = (trRatioStart + trRatioEnd) / 2;
  const targetWindowCount = Math.max(
    1,
    Math.round(((tLast - tFirst + 1) / trSents.length) * srcSents.length),
  );

  const trAnchors = extractAnchors(chosenTrText);
  const srcAnchors = srcSents.map((s) => extractAnchors(s.text));
  const sameCount = srcSents.length === trSents.length;

  let bestOrigRange: [number, number] = [srcSents[0].start, srcSents[0].end];
  let bestScore = -Infinity;

  const maxSpan = Math.min(
    srcSents.length,
    Math.max(targetWindowCount + 1, tLast - tFirst + 2),
  );
  const minSpan = Math.max(1, targetWindowCount - 1);

  for (let i = 0; i < srcSents.length; i++) {
    for (
      let len = minSpan;
      len <= maxSpan && i + len <= srcSents.length;
      len++
    ) {
      const j = i + len - 1;
      const sStartRatio = srcSents[i].start / srcLen;
      const sEndRatio = srcSents[j].end / srcLen;
      const sMidRatio = (sStartRatio + sEndRatio) / 2;

      const midDist = Math.abs(sMidRatio - trMidRatio);
      const startDist = Math.abs(sStartRatio - trRatioStart);
      const endDist = Math.abs(sEndRatio - trRatioEnd);
      let score = 3.0 - (midDist * 3.8 + startDist * 1.4 + endDist * 1.4);

      if (sameCount && i === tFirst && j === tLast) {
        score += 2.2;
      }

      score -= Math.abs(len - targetWindowCount) * 0.55;

      if (trAnchors.length) {
        const winAnchors = Array.from(
          new Set(srcAnchors.slice(i, j + 1).flat()),
        );
        const anchorScore = anchorOverlapScore(trAnchors, winAnchors);
        score +=
          anchorScore -
          (len > targetWindowCount && anchorScore === 0 ? 0.5 : 0);
      }

      if (score > bestScore) {
        bestScore = score;
        bestOrigRange = [srcSents[i].start, srcSents[j].end];
      }
    }
  }

  return {
    blockId: block.id,
    page: block.page,
    origRange: bestOrigRange,
    transRange,
    origText: block.text.slice(bestOrigRange[0], bestOrigRange[1]),
    transText: chosenTrText,
    source: "markdown",
  };
}

/**
 * Reverse alignment for a single character offset inside `block.translation` (or `block.text`).
 */
export function alignMarkdownOffsetToBlock(
  block: MarkdownBlock,
  offset: number,
  inTranslation: boolean,
): SentenceAlignment | null {
  return alignMarkdownSelectionToBlock(block, [offset, offset], inTranslation);
}
