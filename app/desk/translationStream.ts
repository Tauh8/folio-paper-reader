export async function streamAI(
  action: "translate" | "ask",
  payload: object,
  signal: AbortSignal,
  update: (s: string) => void,
) {
  const r = await fetch("/api/reader/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  return readTranslation(r, update);
}

export async function readTranslation(
  r: Response,
  update: (s: string) => void,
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
    if (obj.error) throw new Error("翻译源中断了响应，请重试。");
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
      const chunk = await reader.read();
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
