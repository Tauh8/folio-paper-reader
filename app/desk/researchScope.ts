import type { Paper } from "./data.ts";

export const researchModes = { ask: "联合问答", compare: "观点对比" };
export type ResearchMode = keyof typeof researchModes;
export type Scope = ResearchMode | "notes" | "citations";
export const maxPapers = 10000;
export const limitFor = (scope: Scope) =>
  scope === "citations" ? Infinity : scope === "notes" ? 6 : maxPapers;
export function scopeError(scope: Scope, papers: Paper[]) {
  if (scope === "citations" || (scope === "ask" && !papers.length)) return "";
  if (papers.some((paper) => paper.availability === "reference"))
    return "请移除仅有书目信息的文献。";
  const min = scope === "compare" ? 2 : 1;
  if (papers.length < min || papers.length > limitFor(scope))
    return (
      "请为" +
      (scope === "notes" ? "批注汇总" : researchModes[scope]) +
      "选择 " +
      min +
      " 至 " +
      limitFor(scope).toLocaleString() +
      " 篇本地 PDF。"
    );
  return "";
}
export function matchPapers(papers: Paper[], query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return papers;
  return papers.filter((p) =>
    [p.title, p.translatedTitle, p.authors, p.doi, p.folder, p.year]
      .join(" ")
      .toLowerCase()
      .includes(term),
  );
}
export function paperGroups(papers: Paper[], scope: Scope) {
  const groups = new Map<string, string[]>();
  for (const p of papers) {
    if (!p.folder || (scope !== "citations" && p.availability === "reference"))
      continue;
    let path = "";
    for (const part of p.folder.split(" / ")) {
      path = path ? path + " / " + part : part;
      const items = groups.get(path) ?? [];
      items.push(p.id);
      groups.set(path, items);
    }
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b, "zh"));
}
export function toggleGroup(current: string[], group: string[]) {
  const before = new Set(current);
  if (group.every((id) => before.has(id))) {
    const removing = new Set(group);
    return current.filter((id) => !removing.has(id));
  }
  return [...new Set([...current, ...group])];
}
export function folderLabel(papers: Paper[]) {
  const path = papers[0]?.folder;
  if (!path) return "";
  let shared = path.split(" / ");
  for (const paper of papers) {
    const parts = paper.folder?.split(" / ") ?? [];
    const mismatch = shared.findIndex((p, i) => parts[i] !== p);
    if (mismatch >= 0) shared = shared.slice(0, mismatch);
    if (!shared.length) return "";
  }
  return shared.at(-1) ?? "";
}
