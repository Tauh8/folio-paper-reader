async function withIdleTimeout<T>(
  promise: Promise<T>,
  idleTimeoutMs: number,
  onTimeout: () => void,
): Promise<T> {
  if (!idleTimeoutMs || idleTimeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("模型响应超时，请稍后重试。"));
          onTimeout();
        }, idleTimeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function linkAbortController(parent: AbortSignal) {
  const local = new AbortController();
  const onParentAbort = () => local.abort(parent.reason);
  if (parent.aborted) {
    local.abort(parent.reason);
  } else {
    parent.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    controller: local,
    cleanup: () => parent.removeEventListener("abort", onParentAbort),
  };
}

export async function streamAI(
  action: "translate" | "ask",
  payload: object,
  signal: AbortSignal,
  update: (s: string) => void,
  idleTimeoutMs = 0,
) {
  const { controller, cleanup } = linkAbortController(signal);
  try {
    const r = await withIdleTimeout(
      fetch("/api/reader/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }),
      idleTimeoutMs,
      () => controller.abort(),
    );
    return await readTranslation(r, update, idleTimeoutMs, () =>
      controller.abort(),
    );
  } finally {
    cleanup();
  }
}

export async function readTranslation(
  r: Response,
  update: (s: string) => void,
  idleTimeoutMs = 0,
  onTimeout?: () => void,
) {
  if (!r.ok)
    throw new Error(
      ((await r.json().catch(() => ({}))) as { error?: string }).error ||
        "请求失败，请重试。",
    );
  if (!r.body) throw new Error("翻译源没有返回内容。");
  const reader = r.body.getReader(),
    dec = new TextDecoder();
  let buffer = "",
    out = "",
    done = false;
  function line(s: string) {
    if (done || !s.startsWith("data:")) return;
    const raw = s.slice(5).trim();
    if (!raw) return;
    if (raw === "[DONE]") {
      done = true;
      return;
    }
    const obj = JSON.parse(raw);
    if (obj.error)
      throw new Error(
        typeof obj.error === "string" && obj.error.trim()
          ? obj.error.trim()
          : "翻译源中断了响应，请重试。",
      );
    const choice = obj.choices?.[0];
    if (choice?.delta?.content) {
      out += choice.delta.content;
      update(out);
    }
    if (choice?.finish_reason === "length")
      throw new Error("译文达到模型输出上限，请缩短选段后重试。");
    if (choice?.finish_reason && choice.finish_reason !== "stop")
      throw new Error("翻译源提前结束了响应，请重试。");
    if (choice?.finish_reason === "stop") done = true;
  }
  try {
    while (!done) {
      const chunk = await withIdleTimeout(reader.read(), idleTimeoutMs, () => {
        onTimeout?.();
        void reader.cancel().catch(() => {});
      });
      if (chunk.done) break;
      buffer += dec.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      lines.forEach(line);
    }
    if (!done) line(buffer + dec.decode());
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!done || !out.trim()) throw new Error("响应未完整返回，请重试。");
  return out;
}

export type BatchTranslateInput = {
  id: string;
  text: string;
};

export type BatchTranslateHandlers = {
  onDelta?: (batchId: string, fullSoFar: string) => void;
  onReset?: (batchId: string) => void;
  onDone: (batchId: string, content: string) => void;
  onError: (batchId: string, error: string, fatal: boolean) => void;
};

export async function readBatchTranslateStream(
  r: Response,
  handlers: BatchTranslateHandlers,
  idleTimeoutMs = 50_000,
  onTimeout?: () => void,
) {
  if (!r.ok) {
    const err = new Error(
      ((await r.json().catch(() => ({}))) as { error?: string }).error ||
        "请求失败，请重试。",
    ) as Error & { status?: number };
    err.status = r.status;
    throw err;
  }
  if (!r.body) throw new Error("翻译源没有返回内容。");
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const partials = new Map<string, string>();
  let buffer = "";
  let allDone = false;

  function handleLine(s: string) {
    if (!s.startsWith("data:")) return;
    const raw = s.slice(5).trim();
    if (!raw || raw === "[DONE]") return;
    const obj = JSON.parse(raw) as {
      allDone?: boolean;
      batchId?: string;
      delta?: string;
      reset?: boolean;
      done?: boolean;
      content?: string;
      error?: string;
      fatal?: boolean;
    };
    if (obj.allDone) {
      allDone = true;
      return;
    }
    const bid = obj.batchId;
    if (!bid) return;
    if (obj.reset) {
      partials.delete(bid);
      handlers.onReset?.(bid);
      return;
    }
    if (typeof obj.delta === "string" && obj.delta.length > 0) {
      const next = (partials.get(bid) || "") + obj.delta;
      partials.set(bid, next);
      handlers.onDelta?.(bid, next);
      return;
    }
    if (obj.done) {
      const finalText =
        typeof obj.content === "string" ? obj.content : partials.get(bid) || "";
      partials.delete(bid);
      handlers.onDone(bid, finalText);
      return;
    }
    if (obj.error) {
      partials.delete(bid);
      handlers.onError(bid, obj.error, !!obj.fatal);
    }
  }

  try {
    while (!allDone) {
      const chunk = await withIdleTimeout(reader.read(), idleTimeoutMs, () => {
        onTimeout?.();
        void reader.cancel().catch(() => {});
      });
      if (chunk.done) break;
      buffer += dec.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const ln of lines) handleLine(ln);
    }
    if (!allDone && buffer.trim()) {
      handleLine(buffer + dec.decode());
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function streamBatchTranslate(
  payload: {
    batches: BatchTranslateInput[];
    language: string;
    academic: boolean;
    concurrency: number;
  },
  signal: AbortSignal,
  handlers: BatchTranslateHandlers,
  idleTimeoutMs = 50_000,
) {
  const { controller, cleanup } = linkAbortController(signal);
  try {
    const r = await withIdleTimeout(
      fetch("/api/reader/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "blocks",
          language: payload.language,
          academic: payload.academic,
          concurrency: payload.concurrency,
          batches: payload.batches,
        }),
        signal: controller.signal,
      }),
      idleTimeoutMs,
      () => controller.abort(),
    );
    await readBatchTranslateStream(r, handlers, idleTimeoutMs, () =>
      controller.abort(),
    );
  } finally {
    cleanup();
  }
}
