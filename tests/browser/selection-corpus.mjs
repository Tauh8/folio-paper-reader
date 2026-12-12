// Serve an isolated, read-only PDF selection test. No translations or library writes.
import { execFile } from "node:child_process";
import { lstat, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "vite";

const library = process.argv[2];
if (!library)
  throw Error("Pass the library directory containing papers/ and layout-v1/");
const pdfs = new Map();
const layouts = new Map();
for (const entry of await readdir(path.join(library, "papers"), {
  withFileTypes: true,
})) {
  if (!entry.isFile() || !/^\d+\.pdf$/.test(entry.name)) continue;
  const id = entry.name.slice(0, -4);
  pdfs.set(id, path.resolve(library, "papers", entry.name));
  layouts.set(id, path.resolve(library, "layout-v1", id + ".json"));
}
let sample = "0";
while (pdfs.has(sample)) sample += "0";
pdfs.set(sample, path.resolve("public/papers/bert.pdf"));
const manifest = process.argv[3]
  ? JSON.parse(await readFile(process.argv[3], "utf8"))
  : null;
const uploads = new Map();
if (manifest) {
  for (const { id } of manifest.cases) {
    if (/^xlj-\d+$/.test(id) && pdfs.has(id.slice(4))) continue;
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid PDF identifier");
    const file = path.resolve(library, "uploads", id + ".pdf");
    if (!(await lstat(file)).isFile()) throw Error("Invalid upload");
    uploads.set(id, file);
  }
}

const result = await build({
  configFile: false,
  publicDir: false,
  logLevel: "error",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    write: false,
    target: "esnext",
    lib: {
      entry: manifest
        ? "tests/browser/selection-difficult.mjs"
        : "tests/browser/selection-client.mjs",
      formats: ["es"],
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const assets = new Map(
  [result]
    .flat()
    .flatMap((r) => r.output)
    .map((chunk) => ["/" + chunk.fileName, chunk]),
);
const main = [...assets].find(([, a]) => a.isEntry)[0];
const styles = (
  await Promise.all(
    ["app/globals.css", "app/desk/workspace.css"].map((file) =>
      readFile(file, "utf8"),
    ),
  )
).join("\n");
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const p = url.pathname;
  const send = (type, body) => {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(body);
  };
  if (
    req.headers.host !== address ||
    (p !== "/" && req.headers["sec-fetch-site"] !== "same-origin")
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    if (p === "/")
      return send(
        "text/html; charset=utf-8",
        `<!doctype html><meta charset=utf-8><title>Folio · ${manifest ? "疑难划词测试" : "跨页划词测试"}</title>
      <link rel="stylesheet" href="/style.css"><style>
      #summary {font:16px monospace; padding:9px}
      #root {position:fixed;inset:42px 0 0;display:flex}
      #root section.native {display:flex;flex:1;min-width:0;height:100%;background:#ddd}
      </style><div id="summary">正在启动</div><div id="root" translate="no"></div><script type=module src="${main}"></script>`,
      );
    if (p === "/style.css") return send("text/css", styles);
    if (assets.has(p)) return send("text/javascript", assets.get(p).code);
    if (p === "/manifest")
      return send(
        "application/json",
        JSON.stringify(manifest ?? [...pdfs.keys()]),
      );
    const upload = /^\/api\/library\/papers\/([a-zA-Z0-9_-]+)\/file$/.exec(p);
    if (upload && uploads.has(upload[1]))
      return send("application/pdf", await readFile(uploads.get(upload[1])));
    const file = /^\/local-library\/papers\/(\d+)\.pdf$/.exec(p);
    if (file && pdfs.has(file[1]))
      return send("application/pdf", await readFile(pdfs.get(file[1])));
    const index = /^\/local-library\/layout-v1\/(\d+)\.json$/.exec(p);
    if (index && layouts.has(index[1]))
      return send("application/json", await readFile(layouts.get(index[1])));
    const page = /^\/api\/library\/papers\/xlj-(\d+)\/ocr\/(\d+)$/.exec(p);
    if (req.method === "POST" && page && pdfs.has(page[1])) {
      const port = Number(process.env.FOLIO_OCR_PORT);
      if (port && page[1] !== sample) {
        // The installed Rust reader can supply the exact OCR path used
        // in production. Only allow the matched local, read-only OCR route.
        const response = await fetch("http://127.0.0.1:" + port + p, {
          method: "POST",
          headers: { "X-Reader-Action": "1" },
          redirect: "error",
          signal: AbortSignal.timeout(35000),
        });
        if (!response.ok)
          throw Error("Reader OCR failed for " + page[1] + " page " + page[2]);
        return send("application/json", await response.text());
      }
      const { stdout } = await promisify(execFile)(
        process.env.FOLIO_PYTHON || "python3.12",
        [
          "-c",
          "import json, sys; from page_ocr import recognize_page; print(json.dumps(recognize_page(sys.argv[1], int(sys.argv[2]))))",
          pdfs.get(page[1]),
          page[2],
        ],
        { cwd: "service", timeout: 35000 },
      );
      return send("application/json", stdout);
    }
    if (/^\/pdfjs\/[\w./-]+$/.test(p) || p === "/reader-layout-worker.js") {
      const type = /\.m?js$/.test(p)
        ? "text/javascript"
        : p.endsWith(".wasm")
          ? "application/wasm"
          : "application/octet-stream";
      return send(type, await readFile("public" + p));
    }
  } catch (err) {
    if (err.code !== "ENOENT") console.error(err.message);
  }
  res.writeHead(404);
  res.end();
});
let address;
server.listen(0, "127.0.0.1", () => {
  address = "127.0.0.1:" + server.address().port;
  console.log(
    "Open http://" +
      address +
      "/ in Ego Browser. Stop the local test with Ctrl+C.",
  );
});
