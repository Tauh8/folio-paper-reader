#!/usr/bin/env node
// Ultra-lightweight standalone HTTP server for Folio's vinext production bundle.
// Runs `dist/server/index.js` + serves `dist/client/` directly on Node.js 22+
// without needing Wrangler, Miniflare, or the 107 MB workerd binary.

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { register } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

const MIME_TYPES = {
  ".bcmap": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".onnx": "application/octet-stream",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".pfb": "application/octet-stream",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function parseArgs(argv) {
  const opts = {
    host: "127.0.0.1",
    port: Number(process.env.FOLIO_PORT || 17321),
    envFile: "",
    distDir: path.resolve(process.cwd(), "dist"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--host" && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === "--port" && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === "--env-file" && argv[i + 1]) {
      opts.envFile = argv[++i];
    } else if (arg === "--dist" && argv[i + 1]) {
      opts.distDir = path.resolve(argv[++i]);
    }
  }
  return opts;
}

function loadEnvFile(envFilePath) {
  const values = {};
  if (!envFilePath || !existsSync(envFilePath)) return values;
  const content = readFileSync(envFilePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }
  return values;
}

function resolveStaticFile(clientRoot, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const rel = decoded.replace(/^\/+/, "");
  if (!rel) return null;
  const resolved = path.resolve(clientRoot, rel);
  if (resolved !== clientRoot && !resolved.startsWith(clientRoot + path.sep)) {
    return null;
  }
  try {
    const st = statSync(resolved);
    if (st.isFile()) return { filePath: resolved, stat: st };
  } catch {
    return null;
  }
  return null;
}

function serveStaticFile(req, res, filePath, stat, pathname) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Last-Modified": stat.mtime.toUTCString(),
  };
  if (pathname.startsWith("/_next/static/")) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const [startStr, endStr] = rangeHeader.slice(6).split("-");
    const start = startStr ? Number.parseInt(startStr, 10) : 0;
    const end = endStr ? Number.parseInt(endStr, 10) : stat.size - 1;
    if (
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      start >= 0 &&
      end >= start &&
      end < stat.size
    ) {
      res.writeHead(206, {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(end - start + 1),
      });
      if (req.method === "HEAD") {
        res.end();
      } else {
        createReadStream(filePath, { start, end }).pipe(res);
      }
      return;
    }
    res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
    res.end();
    return;
  }

  res.writeHead(200, {
    ...headers,
    "Content-Length": String(stat.size),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const envFromFile = loadEnvFile(opts.envFile);
  const workerEnv = { ...envFromFile, ...process.env };
  for (const [k, v] of Object.entries(envFromFile)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
  globalThis.__FOLIO_WORKER_ENV__ = workerEnv;

  const clientRoot = path.resolve(opts.distDir, "client");
  const serverEntry = path.resolve(opts.distDir, "server/index.js");
  if (!existsSync(serverEntry)) {
    console.error(`Missing built server entry: ${serverEntry}`);
    process.exit(1);
  }

  // Node's undici fetch requires `duplex: "half"` when forwarding a Web ReadableStream body
  // (Cloudflare Workers fetch does not). Patch globalThis.fetch transparently for worker proxy routes.
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (
      init &&
      init.body &&
      typeof init.body === "object" &&
      typeof init.body.getReader === "function" &&
      init.duplex === undefined
    ) {
      return nativeFetch(input, { ...init, duplex: "half" });
    }
    return nativeFetch(input, init);
  };

  register(new URL("./cf-workers-loader.mjs", import.meta.url));
  const mod = await import(pathToFileURL(serverEntry).href);
  const worker = mod.default;
  if (!worker || typeof worker.fetch !== "function") {
    console.error(`Invalid worker export in ${serverEntry}`);
    process.exit(1);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `${opts.host}:${opts.port}`;
      const fullUrl = new URL(req.url || "/", `http://${host}`);

      if (req.method === "GET" || req.method === "HEAD") {
        const hit = resolveStaticFile(clientRoot, fullUrl.pathname);
        if (hit) {
          serveStaticFile(req, res, hit.filePath, hit.stat, fullUrl.pathname);
          return;
        }
      }

      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else {
          headers.set(key, value);
        }
      }

      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abortController.abort();
      });

      const hasBody = !["GET", "HEAD"].includes(req.method || "GET");
      const requestInit = {
        method: req.method,
        headers,
        signal: abortController.signal,
      };
      if (hasBody) {
        requestInit.body = Readable.toWeb(req);
        requestInit.duplex = "half";
      }

      const webRequest = new Request(fullUrl.href, requestInit);
      const pendingTasks = [];
      const ctx = {
        waitUntil(promise) {
          pendingTasks.push(Promise.resolve(promise).catch(() => {}));
        },
        passThroughOnException() {},
        props: {},
      };

      const webResponse = await worker.fetch(webRequest, workerEnv, ctx);

      const outHeaders = {};
      const setCookies =
        typeof webResponse.headers.getSetCookie === "function"
          ? webResponse.headers.getSetCookie()
          : [];
      for (const [k, v] of webResponse.headers.entries()) {
        const lower = k.toLowerCase();
        if (lower === "set-cookie" || lower === "transfer-encoding") continue;
        outHeaders[k] = v;
      }
      if (setCookies.length > 0) {
        outHeaders["set-cookie"] = setCookies;
      }

      res.writeHead(webResponse.status, webResponse.statusText, outHeaders);
      res.flushHeaders();

      if (!webResponse.body || req.method === "HEAD") {
        res.end();
        return;
      }

      const reader = webResponse.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.writableEnded) {
            const ok = res.write(value);
            if (!ok) {
              await new Promise((resolve) => res.once("drain", resolve));
            }
          }
        }
      } catch (err) {
        if (!abortController.signal.aborted) {
          throw err;
        }
      } finally {
        reader.releaseLock();
        if (!res.writableEnded) res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      if (!res.writableEnded) {
        res.end(`Internal Server Error: ${err?.message || err}`);
      }
    }
  });

  server.listen(opts.port, opts.host, () => {
    console.log(`Folio standalone server listening on http://${opts.host}:${opts.port}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
