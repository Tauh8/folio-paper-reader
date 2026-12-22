import katex from "katex";

export type InlineToken =
  | { kind: "text"; start: number; end: number; value: string }
  | { kind: "inline-math"; start: number; end: number; value: string }
  | { kind: "display-math"; start: number; end: number; value: string }
  | { kind: "code"; start: number; end: number; value: string }
  | { kind: "bold"; start: number; end: number; value: string };

const bareMathSubSupRe =
  /([A-Za-z\u{1D400}-\u{1D7FF}]+(?:[_^]\{[^{}\n]{1,64}\})+)/gu;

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

/**
 * Tokenize inline academic prose containing `$...$`, `$$...$$`, `\(...\)`,
 * `\[...\]`, `` `...` ``, and `**...**` while retaining exact character offsets
 * into the source string so sentence highlighting never disables or tears math.
 */
export function tokenizeInlineRich(text: string): InlineToken[] {
  if (!text) return [];
  const tokens: InlineToken[] = [];
  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    expandBareMathInText(text.slice(plainStart, end), plainStart, tokens);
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

    // 5. Inline code: `...`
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

    // 6. Bold: **...**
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
 * if either endpoint falls inside an inline/display math or code span so
 * KaTeX rendering stays completely intact during sentence highlighting.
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
      // Atomic token (math/code/bold) fully inside [hStart, hEnd] after snapping
      hit.push(tok);
    } else {
      // Split plain text token cleanly at hStart / hEnd
      if (tok.start < hStart) {
        before.push({
          kind: "text",
          start: tok.start,
          end: hStart,
          value: tok.value.slice(0, hStart - tok.start),
        });
      }
      const midStart = Math.max(tok.start, hStart);
      const midEnd = Math.min(tok.end, hEnd);
      if (midEnd > midStart) {
        hit.push({
          kind: "text",
          start: midStart,
          end: midEnd,
          value: tok.value.slice(midStart - tok.start, midEnd - tok.start),
        });
      }
      if (tok.end > hEnd) {
        after.push({
          kind: "text",
          start: hEnd,
          end: tok.end,
          value: tok.value.slice(hEnd - tok.start),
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
