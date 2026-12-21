export type Receipt = { id: string; page: number };
type Update = {
  type: "running" | "done" | "error" | "stopped";
  text: string;
  replace: boolean;
  stage?: string | null;
  receipts?: Receipt[];
  error?: string;
};
export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readEvents<T extends { type: string }>(
  response: Response,
  onUpdate: (event: T) => void,
) {
  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new RequestError(response.status, data?.error || "无法连接阅读助手");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let tail = "",
    finished = false;
  function consume(line: string) {
    if (finished || !line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === "heartbeat") return;
    if (!["running", "done", "error", "stopped"].includes(event.type)) return;
    onUpdate(event);
    finished = event.type !== "running";
  }
  try {
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) {
        consume(tail);
        break;
      }
      const lines = (tail + value).split("\n");
      tail = lines.pop() || "";
      lines.forEach(consume);
    }
  } finally {
    reader.releaseLock();
  }
  if (!finished) throw Error("回答连接中断");
}

export async function followAnswer(
  url: string,
  id: string,
  body: object | undefined,
  signal: AbortSignal,
  onUpdate: (event: Update) => void,
  onReconnect: () => void,
) {
  let create = !!body;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const r = await fetch(create ? url : url + "/" + id, {
        method: create ? "POST" : "GET",
        headers: { "Content-Type": "application/json", "X-Reader-Action": "1" },
        body: create ? JSON.stringify(body) : undefined,
        signal,
        cache: "no-store",
      });
      if (r.ok) create = false;
      await readEvents(r, onUpdate);
      return;
    } catch (e) {
      if (
        signal.aborted ||
        (e instanceof RequestError && e.status < 500) ||
        attempt >= 4
      )
        throw e;
      onReconnect();
      await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
    }
  }
}
