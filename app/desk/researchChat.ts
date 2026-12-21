import type { Source } from "./data.ts";
import type { Destination } from "./Find";

export type Evidence = Destination & { point: string; quote: string };
export type ResearchResult = {
  answer: string;
  model: string;
  evidence: Evidence[];
  unverified: number;
  context?: {
    scanned: number;
    unavailable: number;
    pages: number;
    characters: number;
    sources: { id: string; doc: number; pages: number[] }[];
    cardsUsed?: number;
    pdfReadDocs?: number;
    webSearches?: number;
    contextWindow?: number;
    compactions?: number;
    toolCalls?: number;
    mode?: "agent" | "retrieval";
  } | null;
};
export type Task = {
  id: string;
  thread?: string;
  provider?: string;
  ids: string[];
  question: string;
  time: number;
  status: "running" | "stopped" | "failed" | "done";
  webSearch?: boolean;
  error?: string;
  partial?: string;
  result?: ResearchResult;
};

// Pre-0.8.1 tasks remain individually readable without rewriting the library.
export const threadId = (turn: Task) => turn.thread || turn.id;

export function conversations(tasks: Task[]) {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    const id = threadId(task);
    const turns = groups.get(id) || [];
    turns.push(task);
    groups.set(id, turns);
  }
  for (const turns of groups.values()) turns.reverse();
  return groups;
}

export function samePapers(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// Store no model credentials or endpoint URLs in conversation history.
export async function providerId(source: Source) {
  const data = new TextEncoder().encode(
    JSON.stringify([source.base, source.model]),
  );
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}

export function recentHistory(
  tasks: Task[],
  thread: string,
  ids: string[],
  provider: string,
) {
  const history: { role: "user" | "assistant"; content: string }[] = [];
  // Storage is newest first. A change of documents (including numbering) or
  // model starts a fresh context, even when the old scope is selected again.
  for (const task of tasks) {
    if (threadId(task) !== thread) continue;
    if (!samePapers(task.ids, ids)) break;
    if (task.status !== "done" || !task.result) continue;
    if (task.provider !== provider) break;
    history.unshift(
      { role: "user", content: task.question },
      {
        role: "assistant",
        content: Array.from(task.result.answer).slice(0, 4000).join(""),
      },
    );
    if (history.length === 12) break;
  }
  return history;
}
