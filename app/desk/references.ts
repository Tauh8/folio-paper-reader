import type { Paper } from "./data.ts";

function escapeField(value: string) {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\{}&%$#_^~]/g, (c) =>
      c === "\\"
        ? "\\textbackslash{}"
        : c === "~"
          ? "\\textasciitilde{}"
          : c === "^"
            ? "\\textasciicircum{}"
            : "\\" + c,
    );
}

export function reference(p: Paper) {
  return [
    p.authors,
    p.year ? "(" + p.year + ")" : "",
    p.title,
    p.venue,
    p.doi
      ? "https://doi.org/" + p.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
      : p.sourceUrl,
  ]
    .filter(Boolean)
    .join(". ");
}

export function bibtex(papers: Paper[]) {
  const keys = new Set<string>();
  return papers
    .map((p) => {
      const kind = p.venue
        ? /proceedings|conference|symposium|workshop/i.test(p.venue)
          ? "inproceedings"
          : "article"
        : "misc";
      const base =
        ((p.authors || "")
          .split(",")[0]
          ?.trim()
          .split(/\s+/)
          .at(-1)
          ?.replace(/[^\p{L}]/gu, "") || "Folio") +
        (p.year || "") +
        p.id.replace(/[^\w-]/g, "").slice(-7);
      let key = base,
        i = 1;
      while (keys.has(key)) key = base + "_" + i++;
      keys.add(key);
      const fields: Record<string, string | undefined> = {
        title: p.title,
        author: p.authors
          ?.split(/\s*(?:;|；|,|\band\b)\s*/)
          .filter(Boolean)
          .join(" and "),
        year: p.year ? String(p.year) : undefined,
        [kind === "inproceedings" ? "booktitle" : "journal"]: p.venue,
        doi: p.doi?.replace(/^https?:\/\/(dx\.)?doi\.org\//i, ""),
        url: p.sourceUrl,
      };
      return (
        "@" +
        kind +
        "{" +
        key +
        ",\n" +
        Object.entries(fields)
          .filter(([, v]) => v?.trim())
          .map(([k, v]) => "  " + k + " = {" + escapeField(v!) + "}")
          .join(",\n") +
        "\n}"
      );
    })
    .join("\n\n");
}
export function downloadText(name: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
