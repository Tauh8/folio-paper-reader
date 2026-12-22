import type { Paper, LibraryState } from "./data.ts";
export function trash(s: LibraryState, ids: string[]) {
  return { ...s, removed: [...new Set([...s.removed, ...ids])] };
}
export function restorePaper(s: LibraryState, id: string) {
  return { ...s, removed: s.removed.filter((x) => x !== id) };
}
// Titles are independent of the PDF storage key, imported metadata and annotations.
export function renamePaper(
  state: LibraryState,
  paper: Pick<Paper, "id" | "title">,
  original: string,
  input: string,
): LibraryState {
  const title = input.trim();
  if (!title || !/[^\s\p{Cf}]/u.test(title) || /\p{Cc}/u.test(title))
    throw Error("请输入有效的文献标题。");
  const { id } = paper;
  if (state.removed.includes(id)) throw Error("这篇文献已移至回收站。");
  const metadata = { ...state.metadata };
  const fields = { ...metadata[id] };
  const current = fields.title ?? original;
  if (current === title) return state;
  if (current !== paper.title)
    throw Error("另一窗口已修改标题，请重新打开重命名。");
  if (title === original) delete fields.title;
  else fields.title = title;
  if (Object.keys(fields).length) metadata[id] = fields;
  else delete metadata[id];
  return { ...state, metadata };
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
  const mergedTags = [
    ...new Set([...(s.tags?.[p.id] ?? []), ...(s.tags?.[extra.id] ?? [])]),
  ];
  const tags =
    s.tags || mergedTags.length
      ? { ...s.tags, ...(mergedTags.length ? { [p.id]: mergedTags } : {}) }
      : undefined;
  let relations = s.relations;
  if (s.relations && s.relations[extra.id]?.length) {
    const nextRel: Record<string, string[]> = { ...s.relations };
    for (const neighbor of s.relations[extra.id]) {
      if (neighbor === p.id) continue;
      nextRel[p.id] = [...new Set([...(nextRel[p.id] ?? []), neighbor])];
      nextRel[neighbor] = [
        ...new Set([
          ...(nextRel[neighbor] ?? []).filter((x) => x !== extra.id),
          p.id,
        ]),
      ];
    }
    relations = nextRel;
  }
  return trash(
    {
      ...s,
      stars,
      ...(tags ? { tags } : {}),
      ...(relations ? { relations } : {}),
      metadata: { ...s.metadata, [p.id]: fields },
    },
    [extra.id],
  );
}
