type Subset = {
  differences?: string[];
  widths?: number[];
  toUnicode?: { _map?: string[] };
};

// A broken ToUnicode table may map several distinct glyphs to the same
// noncharacter. Only repair an isolated glyph if the PDF identifies it uniquely.
export function readSubsetText(text: string, advance: number, font: Subset) {
  const names = font.differences;
  if (!names?.length) return text;
  if (text === "\uFFFF" || text === "\uFFFD") {
    const candidates = names.filter(
      (_, code) =>
        font.toUnicode?._map?.[code] === text &&
        Math.abs((font.widths?.[code] ?? NaN) - advance) < 0.75,
    );
    if (
      candidates.length === 1 &&
      /^[A-Za-z](?:_[A-Za-z])+$/.test(candidates[0])
    )
      return candidates[0].replaceAll("_", "");
    return text;
  }
  return text.replace(/[!"#$%]/g, (char) => {
    const name = names[char.charCodeAt(0)] || "";
    return /^f_(?:f_?)?[ilf]$/.test(name) ? name.replaceAll("_", "") : char;
  });
}

// Line wrapping does not distinguish a discretionary hyphen from a lexical one.
// Use an unbroken occurrence in the selection first, then common compound forms.
export function wrapJoin(left: string, right: string, context: string) {
  const before = left.match(/([A-Za-z]+(?:-[A-Za-z]+)*)-$/)?.[1];
  const after = right.match(/^[a-z][a-z]*(?:-[A-Za-z]+)*/)?.[0];
  if (!before || !after) return null;
  if (before.length === 1) return "-";
  const seen = (word: string) =>
    new RegExp("\\b" + word + "\\b", "i").test(context);
  if (seen(before + "-" + after)) return "-";
  if (seen(before + after)) return "";
  return /^(?:based|level|aware|specific|adaptive|hop|free|driven|dependent|independent)$/.test(
    after,
  ) ||
    /^(?:and|or)-/.test(after) ||
    /-to$/.test(before)
    ? "-"
    : "";
}

export function cleanText(text: string) {
  const raw = text.replace(/\u00ad/g, "");
  return raw
    .replace(
      /([A-Za-z]+(?:-[A-Za-z]+)*)-\s*\n\s*(?=[a-z])/g,
      (match, left: string, index: number) =>
        left +
        (wrapJoin(left + "-", raw.slice(index + match.length), raw) ?? "-"),
    )
    .replace(/\s+/g, " ")
    .trim();
}
