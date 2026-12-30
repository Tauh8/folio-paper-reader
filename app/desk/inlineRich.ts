import katex from "katex";
import { parseInternalHref } from "./markdownLinks.ts";
import { normalizeExternalUrl } from "./openExternal.ts";

export type InlineToken =
  | { kind: "text"; start: number; end: number; value: string }
  | { kind: "inline-math"; start: number; end: number; value: string }
  | { kind: "display-math"; start: number; end: number; value: string }
  | { kind: "code"; start: number; end: number; value: string }
  | { kind: "bold"; start: number; end: number; value: string }
  | {
      kind: "link";
      start: number;
      end: number;
      label: string;
      href: string;
      internal?: { page: number; y?: number };
    };

const bareMathSubSupRe =
  /([A-Za-z\u{1D400}-\u{1D7FF}]+(?:[_^]\{[^{}\n]{1,64}\})+)/gu;

// Match bare URLs, arXiv IDs, DOI identifiers, and email addresses in plain text.
const autoLinkRe =
  /(https?:\/\/[^\s<>"{}|\\^`[\]（）【】《》，。；：！？]+|\bwww\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>"{}|\\^`[\]（）【】《》，。；：！？]*)?|\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?|\bdoi:\s*10\.\d{4,9}\/[^\s<>"{}|\\^`[\]（）【】《》，。；：！？]+|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b)/gi;

function trimBalancedUrlTail(raw: string): string {
  let out = raw;
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (/[.,;:!?'"，。；：！？、]/.test(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const opens = (out.match(/\(/g) || []).length;
      const closes = (out.match(/\)/g) || []).length;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

function resolveAutoLink(raw: string): { label: string; href: string } | null {
  const cleaned = trimBalancedUrlTail(raw);
  if (!cleaned) return null;

  const arxiv = /^arXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)$/i.exec(cleaned);
  if (arxiv) {
    return { label: cleaned, href: `https://arxiv.org/abs/${arxiv[1]}` };
  }
  const doi = /^doi:\s*(10\.\d{4,9}\/\S+)$/i.exec(cleaned);
  if (doi) {
    return { label: cleaned, href: `https://doi.org/${doi[1]}` };
  }
  if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(cleaned)) {
    const mailto = normalizeExternalUrl("mailto:" + cleaned);
    return mailto ? { label: cleaned, href: mailto } : null;
  }
  const normalized = normalizeExternalUrl(cleaned);
  return normalized ? { label: cleaned, href: normalized } : null;
}

function expandBareMathInText(
  text: string,
  baseStart: number,
  out: InlineToken[],
) {
  let last = 0;
  for (const m of text.matchAll(bareMathSubSupRe)) {
    const idx = m.index!;
    if (idx > last) {
      out.push({
        kind: "text",
        start: baseStart + last,
        end: baseStart + idx,
        value: text.slice(last, idx),
      });
    }
    out.push({
      kind: "inline-math",
      start: baseStart + idx,
      end: baseStart + idx + m[0].length,
      value: m[0].normalize("NFKC"),
    });
    last = idx + m[0].length;
  }
  if (last < text.length) {
    out.push({
      kind: "text",
      start: baseStart + last,
      end: baseStart + text.length,
      value: text.slice(last),
    });
  }
}

function expandPlainText(text: string, baseStart: number, out: InlineToken[]) {
  let last = 0;
  for (const m of text.matchAll(autoLinkRe)) {
    const idx = m.index!;
    const resolved = resolveAutoLink(m[0]);
    if (!resolved) continue;
    const endIdx = idx + resolved.label.length;
    if (idx > last) {
      expandBareMathInText(text.slice(last, idx), baseStart + last, out);
    }
    out.push({
      kind: "link",
      start: baseStart + idx,
      end: baseStart + endIdx,
      label: resolved.label,
      href: resolved.href,
    });
    last = endIdx;
  }
  if (last < text.length) {
    expandBareMathInText(text.slice(last), baseStart + last, out);
  }
}

/**
 * Parse a Markdown link `[label](href)` starting at index `i` (where `text[i] === "["`).
 * Supports nested brackets / balanced parentheses inside URLs, external URLs
 * (`http:`, `https:`, `mailto:`), and internal anchors (`#folio-dest-...`, `#page-...`).
 */
function parseMarkdownLinkAt(
  text: string,
  i: number,
): {
  end: number;
  label: string;
  href: string;
  internal?: { page: number; y?: number };
} | null {
  if (text[i] !== "[" || (i > 0 && text[i - 1] === "\\")) return null;
  let depth = 0;
  let closeBracket = -1;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\n") return null;
    if (ch === "\\" && j + 1 < text.length) {
      j++;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      if (depth === 0) {
        closeBracket = j;
        break;
      }
      depth--;
    }
  }
  if (closeBracket <= i + 1 || text[closeBracket + 1] !== "(") return null;

  let parenDepth = 0;
  let closeParen = -1;
  for (let j = closeBracket + 2; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\n" || /\s/.test(ch)) {
      // Allow optional title only after URL, stop if whitespace breaks malformed link
      if (ch === "\n") return null;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") {
      if (parenDepth === 0) {
        closeParen = j;
        break;
      }
      parenDepth--;
    }
  }
  if (closeParen <= closeBracket + 2) return null;

  const rawLabel = text
    .slice(i + 1, closeBracket)
    .replace(/\\([[\]])/g, "$1")
    .trim();
  const rawHref = text.slice(closeBracket + 2, closeParen).trim();
  if (!rawLabel || !rawHref) return null;

  const internal = parseInternalHref(rawHref);
  if (internal) {
    return {
      end: closeParen + 1,
      label: rawLabel,
      href: rawHref,
      internal,
    };
  }
  const external = normalizeExternalUrl(rawHref);
  if (!external) return null;
  return {
    end: closeParen + 1,
    label: rawLabel,
    href: external,
  };
}

/**
 * Tokenize inline academic prose containing `$...$`, `$$...$$`, `\(...\)`,
 * `\[...\]`, `[label](url)`, bare URLs/DOIs/arXiv IDs, `` `...` ``, and
 * `**...**` while retaining exact character offsets into the source string so
 * sentence highlighting never disables or tears math or hyperlinks.
 */
export function tokenizeInlineRich(text: string): InlineToken[] {
  if (!text) return [];
  const tokens: InlineToken[] = [];
  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    expandPlainText(text.slice(plainStart, end), plainStart, tokens);
  };

  while (i < text.length) {
    // 1. Display math: $$...$$
    if (
      text[i] === "$" &&
      text[i + 1] === "$" &&
      (i === 0 || text[i - 1] !== "\\")
    ) {
      let end = text.indexOf("$$", i + 2);
      while (end > i + 2 && text[end - 1] === "\\") {
        end = text.indexOf("$$", end + 2);
      }
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim();
        if (inner) {
          flushPlain(i);
          tokens.push({
            kind: "display-math",
            start: i,
            end: end + 2,
            value: inner,
          });
          i = end + 2;
          plainStart = i;
          continue;
        }
      }
    }

    // 2. Display math: \[...\]
    if (text[i] === "\\" && text[i + 1] === "[") {
      const end = text.indexOf("\\]", i + 2);
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim();
        if (inner) {
          flushPlain(i);
          tokens.push({
            kind: "display-math",
            start: i,
            end: end + 2,
            value: inner,
          });
          i = end + 2;
          plainStart = i;
          continue;
        }
      }
    }

    // 3. Inline math: \(...\)
    if (text[i] === "\\" && text[i + 1] === "(") {
      const end = text.indexOf("\\)", i + 2);
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim();
        if (inner) {
          flushPlain(i);
          tokens.push({
            kind: "inline-math",
            start: i,
            end: end + 2,
            value: inner,
          });
          i = end + 2;
          plainStart = i;
          continue;
        }
      }
    }

    // 4. Inline math: $...$ (single line, non-empty, not escaped \$)
    if (
      text[i] === "$" &&
      text[i + 1] !== "$" &&
      (i === 0 || text[i - 1] !== "\\")
    ) {
      let end = -1;
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\n") break;
        if (text[j] === "$" && text[j - 1] !== "\\") {
          end = j;
          break;
        }
      }
      if (end > i + 1) {
        const inner = text.slice(i + 1, end);
        // Guard against stray "$5 ... $10" currency spans (leading/trailing spaces with pure digits)
        const looksLikeCurrency =
          /^\s+\d/.test(inner) ||
          (/\d\s+$/.test(inner) && !/[\\_^=<>+\-*/{}()[\]]/.test(inner));
        if (inner.trim() && !looksLikeCurrency) {
          flushPlain(i);
          tokens.push({
            kind: "inline-math",
            start: i,
            end: end + 1,
            value: inner.trim(),
          });
          i = end + 1;
          plainStart = i;
          continue;
        }
      }
    }

    // 5. Markdown hyperlink: [label](href)
    if (text[i] === "[") {
      const link = parseMarkdownLinkAt(text, i);
      if (link) {
        flushPlain(i);
        tokens.push({
          kind: "link",
          start: i,
          end: link.end,
          label: link.label,
          href: link.href,
          internal: link.internal,
        });
        i = link.end;
        plainStart = i;
        continue;
      }
    }

    // 6. Inline code: `...`
    if (text[i] === "`" && text[i + 1] !== "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1 && !text.slice(i + 1, end).includes("\n")) {
        flushPlain(i);
        tokens.push({
          kind: "code",
          start: i,
          end: end + 1,
          value: text.slice(i + 1, end),
        });
        i = end + 1;
        plainStart = i;
        continue;
      }
    }

    // 7. Bold: **...**
    if (
      text[i] === "*" &&
      text[i + 1] === "*" &&
      text[i + 2] &&
      !/\s/.test(text[i + 2])
    ) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2 && !text.slice(i + 2, end).includes("\n")) {
        flushPlain(i);
        tokens.push({
          kind: "bold",
          start: i,
          end: end + 2,
          value: text.slice(i + 2, end),
        });
        i = end + 2;
        plainStart = i;
        continue;
      }
    }

    i++;
  }

  flushPlain(text.length);
  return tokens;
}

/**
 * Partition inline tokens around `highlightRange`, snapping boundaries outward
 * if either endpoint falls inside an inline/display math, link, or code span so
 * KaTeX and hyperlink rendering stay completely intact during highlighting.
 */
export function splitTokensWithHighlight(
  text: string,
  highlightRange?: [number, number] | null,
): {
  before: InlineToken[];
  hit: InlineToken[];
  after: InlineToken[];
  snappedRange: [number, number] | null;
} {
  const tokens = tokenizeInlineRich(text);
  if (
    !highlightRange ||
    highlightRange[1] <= highlightRange[0] ||
    highlightRange[0] < 0 ||
    highlightRange[1] > text.length
  ) {
    return { before: tokens, hit: [], after: [], snappedRange: null };
  }

  let [hStart, hEnd] = highlightRange;
  for (const tok of tokens) {
    if (tok.kind === "text") continue;
    if (hStart > tok.start && hStart < tok.end) hStart = tok.start;
    if (hEnd > tok.start && hEnd < tok.end) hEnd = tok.end;
  }

  const before: InlineToken[] = [];
  const hit: InlineToken[] = [];
  const after: InlineToken[] = [];

  for (const tok of tokens) {
    if (tok.end <= hStart) {
      before.push(tok);
    } else if (tok.start >= hEnd) {
      after.push(tok);
    } else if (tok.kind !== "text") {
      // Atomic token (math/code/bold/link) fully inside [hStart, hEnd] after snapping
      hit.push(tok);
    } else {
      // Split plain text token cleanly at hStart / hEnd
      if (tok.start < hStart) {
        before.push({
          kind: "text",
          start: tok.start,
          end: hStart,
          value: text.slice(tok.start, hStart),
        });
      }
      const midStart = Math.max(tok.start, hStart);
      const midEnd = Math.min(tok.end, hEnd);
      if (midEnd > midStart) {
        hit.push({
          kind: "text",
          start: midStart,
          end: midEnd,
          value: text.slice(midStart, midEnd),
        });
      }
      if (tok.end > hEnd) {
        after.push({
          kind: "text",
          start: hEnd,
          end: tok.end,
          value: text.slice(hEnd, tok.end),
        });
      }
    }
  }

  return { before, hit, after, snappedRange: [hStart, hEnd] };
}

export function renderKatexHtml(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
    });
  } catch {
    return expr;
  }
}
