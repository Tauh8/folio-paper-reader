import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const translation = [
  "第一栏的末句应与下一栏的首句连起来读。",
  "两句之间的联系，决定了整段话的含义。\n\n",
  "下一栏延续了这一论证。",
  "翻译完整的段落，有助于保留证据的上下文。",
];
const answer = [
  "## 从问题到证据\n\n",
  "阅读时可以沿着这三个步骤回到论文。\n\n",
  "```mermaid\nflowchart TD\n",
  ' A["提出问题"] --> B["定位原文"]\n',
  ' B --> C["保存批注"]\n',
  "```\n\n",
  "**核对出处。** 批注随 PDF 保存，再次打开时仍能找到同一段证据。[第 1 页](#page-1)",
];

// Replay model traffic only. The document, UI, PDF writes and reloads use the application.
export function replayProxy(webPort, received) {
  return http.createServer(async (req, res) => {
    if (
      req.url === "/api/reader/translate" ||
      req.url === "/api/library/papers/xlj-1/chat"
    ) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const translate = req.url.endsWith("/translate");
      received.push({ translate, body });
      res.writeHead(200, {
        "Content-Type": translate
          ? "text/event-stream"
          : "application/x-ndjson",
        "Cache-Control": "no-store",
      });
      const longAnswer = body.question === "长回答滚动回归";
      const content = longAnswer
        ? Array.from(
            { length: 36 },
            (_, i) => "第 " + i + " 处证据。分段核对原文与标注。\n\n",
          )
        : answer;
      const output = translate
        ? body.mode === "title"
          ? ["示例译名"]
          : translation
        : content;
      for (const text of output) {
        const data = translate
          ? { choices: [{ delta: { content: text } }] }
          : { type: "running", text, replace: false };
        res.write((translate ? "data: " : "") + JSON.stringify(data) + "\n\n");
        await delay(longAnswer ? 130 : translate ? 270 : 380);
      }
      res.end(
        translate
          ? "data: [DONE]\n\n"
          : JSON.stringify({
              type: "done",
              text: content.join(""),
              replace: true,
            }) + "\n",
      );
      return;
    }
    const headers = { ...req.headers, host: "127.0.0.1:" + webPort };
    if (headers.origin === "http://" + req.headers.host)
      headers.origin = "http://" + headers.host;
    const proxy = http.request(
      {
        host: "127.0.0.1",
        port: webPort,
        path: req.url,
        method: req.method,
        headers,
      },
      (upstream) => {
        res.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(res);
      },
    );
    proxy.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(proxy);
  });
}
