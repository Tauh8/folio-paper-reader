import type { Paper, LibraryState } from "./data.ts";
export function trash(s: LibraryState, ids: string[]) {
  return { ...s, removed: [...new Set([...s.removed, ...ids])] };
}
export function restorePaper(s: LibraryState, id: string) {
  return { ...s, removed: s.removed.filter((x) => x !== id) };
}
export function duplicatePairs(papers: Paper[]) {
  const known = new Map<string, Paper>();
  const pairs: { keep: Paper; extra: Paper; match: string }[] = [];
  for (const p of papers) {
    const title = p.title
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
    const keys = [
      p.sha256 && "文件 " + p.sha256,
      p.doi &&
        "DOI " +
          p.doi
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\/(dx\.)?doi\.org\//, ""),
      title.length >= 16 && "标题 " + title,
    ].filter((x): x is string => !!x);
    const key = keys.find((k) => known.has(k));
    if (key) {
      const other = known.get(key)!;
      const swap =
        other.availability === "reference" && p.availability !== "reference";
      pairs.push({
        keep: swap ? p : other,
        extra: swap ? other : p,
        match: key.split(" ")[0],
      });
    }
    for (const k of keys)
      if (!known.has(k) || known.get(k)?.availability === "reference")
        known.set(k, p);
  }
  return pairs;
}
export function mergePaper(
  s: LibraryState,
  p: Paper,
  extra: Paper,
): LibraryState {
  const fields = { ...s.metadata?.[p.id] };
  for (const k of [
    "authors",
    "venue",
    "sourceUrl",
    "abstract",
    "translatedTitle",
    "doi",
  ] as const)
    if (!p[k] && extra[k]) fields[k] = extra[k];
  if (!p.year && extra.year) fields.year = extra.year;
  const stars = s.stars.includes(extra.id)
    ? [...new Set([...s.stars, p.id])]
    : s.stars;
  return trash({ ...s, stars, metadata: { ...s.metadata, [p.id]: fields } }, [
    extra.id,
  ]);
}
