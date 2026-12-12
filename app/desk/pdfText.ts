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
  return (before.toLowerCase() === "co" &&
    /^(?:design|train|author|occur|exist|locat|optim|adapt|learn|evol)/.test(
      after,
    )) ||
    /^(?:based|level|aware|specific|adaptive|hop|free|driven|dependent|independent)$/.test(
      after,
    ) ||
    (before.toLowerCase() === "machine" && /^[a-z]+ed$/.test(after)) ||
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

// Work on lines in reading order. A mention of "abstract" inside a paragraph
// or an Introduction in the neighbouring column is not an abstract heading.
export function abstractSection(text: string) {
  const heading =
    /^[ \t]*(?:abstract|摘[ \t]*要)[ \t]*(?:[:.：—–-]+[ \t]*|\r?$)/im.exec(
      text,
    );
  if (!heading) return null;
  const body = text.slice(heading.index + heading[0].length).trimStart();
  const boundary =
    /^[ \t]*(?:(?:(?:\d+(?:\.\d+)*|[IVX]+)[.)]?[ \t\n]*)?(?:introduction|background|overview|preliminaries|引言|绪论)(?=\s|[.:：—–-]|$)|key[ -]?words?\b|index terms\b|CCS concepts\b|(?:ACM|PVLDB) (?:reference format|artifact availability)\b|additional key words\b|关键词|关键字|(?:figure|table)\s+\d+[.:]|this work is licensed\b|permission to make digital\b)/im.exec(
      body,
    );
  const content = body
    .slice(0, boundary?.index)
    .replace(
      /This (?:CVPR|ICCV|WACV) paper is the Open Access version[\s\S]{0,400}?IEEE Xplore\.?[ \t]*\d*/gi,
      "",
    )
    .replace(/^[ \t]*[∗*†‡]?[ \t]*corresponding authors?\.?[ \t]*$/gim, "")
    .replace(/\u0002/g, "");
  return { text: cleanText(content).slice(0, 12000), ended: !!boundary };
}
