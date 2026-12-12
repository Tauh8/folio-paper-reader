// Cross-page acceptance on the bundled public sample, using desktop WebKit.
// The temporary library is deliberately empty. No local library or model needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import "../../scripts/pdf-assets.mjs";

const dir = await mkdtemp(path.join(os.tmpdir(), "folio-webkit-"));
const file = path.join(dir, "summary.json");
let server;
try {
  await mkdir(path.join(dir, "papers"));
  server = spawn(
    process.execPath,
    ["tests/browser/selection-corpus.mjs", dir],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const stream = createInterface({ input: server.stdout });
  let url;
  for await (const line of stream) {
    url = /^Open (http:\/\/127\.0\.0\.1:\d+\/) /.exec(line)?.[1];
    if (url) break;
  }
  assert(url, "The test server did not start");
  const run = spawn(
    "swift",
    ["tests/selection-webkit.swift", url + "?ids=0&reflow=1", file],
    { stdio: "inherit" },
  );
  const [code] = await once(run, "exit");
  assert.equal(code, 0);
  const summary = JSON.parse(await readFile(file, "utf8"));
  assert(summary.done);
  assert.equal(summary.docs.length, 1);
  assert.equal(summary.docs[0][0], "0");
  assert.equal(summary.passed, summary.docs[0][1] - 1);
  assert(summary.passed > 0);
  assert.equal(summary.reflows, 4);
  assert.deepEqual(summary.errors, []);
} finally {
  server?.kill();
  await rm(dir, { recursive: true, force: true });
}
