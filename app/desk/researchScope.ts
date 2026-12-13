import type { Paper } from "./data.ts";

export const researchModes = { ask: "联合问答", compare: "观点对比" };
export type ResearchMode = keyof typeof researchModes;
export type Scope = ResearchMode | "notes" | "citations";
export const maxPapers = 6;

export function scopeError(scope: Scope, papers: Paper[]) {
  if (scope === "citations" || (scope === "ask" && !papers.length)) return "";
  if (papers.some((paper) => paper.availability === "reference"))
    return "请移除仅有书目信息的文献。";
  const min = scope === "compare" ? 2 : 1;
  if (papers.length < min || papers.length > maxPapers)
    return `请为${scope === "notes" ? "批注汇总" : researchModes[scope]}选择 ${min} 至 ${maxPapers} 篇本地 PDF。`;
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
