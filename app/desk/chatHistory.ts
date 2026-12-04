import type { Segment } from "./marks";
import type { Receipt } from "./chatStream";
export type Entry = {
  runId?: string;
  prefixLength?: number;
  attempt?: number;
  receipts?: Receipt[];
  stopped?: boolean;
  role: "user" | "assistant";
  content: string;
  id?: string;
  incomplete?: boolean;
  quote?: string;
  segments?: Segment[];
  written?: number[];
};

export function mergeTurn(
  history: Entry[],
  user: Entry | undefined,
  entry: Entry,
): Entry[] {
  const stored = [...history];
  let index = stored.findIndex((m) => m.id === entry.id);
  if (index < 0 && !user?.id && user) {
    // A resumed conversation from a version without message IDs.
    index = stored.findLastIndex(
      (m, i) =>
        m.role === "assistant" &&
        !m.id &&
        stored[i - 1]?.content === user.content,
    );
  }
  if (index < 0) {
    if (user && !stored.some((m) => user.id && m.id === user.id))
      stored.push(user);
    stored.push(entry);
  } else {
    const saved = stored[index];
    if ((saved.attempt || 0) > (entry.attempt || 0)) return stored;
    if (
      saved.runId === entry.runId &&
      entry.incomplete &&
      (!saved.incomplete || saved.content.length > entry.content.length)
    )
      return stored;
    stored[index] = entry;
  }
  return stored.slice(-40);
}
