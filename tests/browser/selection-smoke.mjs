// Selection acceptance on the bundled public sample, using desktop WebKit.
// The temporary library is deliberately empty. No local library or model needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import "../../scripts/pdf-assets.mjs";

const dir = await mkdtemp(path.join(os.tmpdir(), "folio-webkit-"));
async function run(name, query, manifest, attempt = 1) {
  const file = path.join(dir, name + ".json");
  const server = spawn(
    process.execPath,
    [
      "tests/browser/selection-corpus.mjs",
      dir,
      ...(manifest ? [manifest] : []),
    ],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  try {
    const stream = createInterface({ input: server.stdout });
    let url;
    for await (const line of stream) {
      url = /^Open (http:\/\/127\.0\.0\.1:\d+\/) /.exec(line)?.[1];
      if (url) break;
    }
    assert(url, "The test server did not start");
    const check = spawn(
      "swift",
      ["tests/selection-webkit.swift", url + query, file],
      { stdio: "inherit" },
    );
    const [code] = await once(check, "exit");
    if (code !== 0) {
      // The Swift runner writes its measurements before checking their
      // counts. Print the first failing stage before the temp dir goes away.
      const raw = await readFile(file, "utf8").catch(() => null);
      if (raw) {
        const data = JSON.parse(raw);
        for (const row of data.reports ?? []) {
          if (row.problems.length)
            console.error("WebKit case failed", JSON.stringify(row));
        }
        for (const row of data.physical ?? []) {
          if (row.missing.length || row.mouse?.some((issues) => issues.length))
            console.error("WebKit input failed", JSON.stringify(row));
        }
        for (const issue of data.errors ?? [])
          console.error("WebKit page failed", JSON.stringify(issue));
        if (
          attempt === 1 &&
          code === 1 &&
          name === "pages" &&
          data.done &&
          data.total === 1 &&
          data.passed === 0 &&
          data.errors?.length === 1 &&
          data.errors[0].p === 1 &&
          data.errors[0].id === "0" &&
          data.errors[0].error === "PDF text layer timeout" &&
          ["mount", "initial-fit", "boundary", "boundary-zoom"].includes(
            data.errors[0].diagnostics?.stage,
          )
        ) {
          console.warn(
            "::warning::WebKit timed out loading the first page pair before any drag. Retrying the complete run once in a fresh process.",
          );
          server.kill();
          return run(name + "-retry", query, manifest, 2);
        }
      }
    }
    assert.equal(code, 0);
    return JSON.parse(await readFile(file, "utf8"));
  } finally {
    server.kill();
  }
}

try {
  await mkdir(path.join(dir, "papers"));
  const summary = await run("pages", "?ids=0&reflow=1&checkInk=1&lifecycle=1");
  assert(summary.done);
  assert.equal(summary.docs.length, 1);
  assert.equal(summary.docs[0][0], "0");
  assert.equal(summary.passed, summary.docs[0][1] - 1);
  assert(summary.passed > 0);
  assert.equal(summary.reflows, 4);
  assert.equal(summary.inkChecks, 2);
  assert.equal(summary.lifecycleChecks, 7);
  console.log("Quote positions", JSON.stringify(summary.quoteOffsets));
  assert.equal(summary.gapChecks, 4 * summary.passed);
  assert.deepEqual(summary.errors, []);

  // BERT, physical page 15. Independent PDFium glyph positions, in points.
  // Figure 4 sits above BOTH columns and contains a repeated text label.
  // A body drag must skip it, while starting inside the label must select it.
  const paper = {
    id: "xlj-0",
    sha256: "987545ffb087f1ece898142c403a516baeabeb70ce19089397fac6f7db12c3d4",
    page: 15,
    width: 595.276,
    height: 841.89,
    margin: [-0.02, -0.02],
  };
  const cases = [
    {
      ...paper,
      kind: "cross-column",
      lines: [
        [143.564, 762.966, 266.16, 10.909, "(Dolan and Brockett, 2005)."],
        [
          307.276,
          495.463,
          485.89,
          10.909,
          "RTE Recognizing Textual Entailment",
        ],
      ],
    },
    {
      ...paper,
      kind: "figure-label",
      lines: [[376.171, 214.217, 423.269, 6.471, "Single Sentence"]],
    },
  ];
  const manifest = path.join(dir, "cases.json");
  await writeFile(manifest, JSON.stringify({ cases }));
  const result = await run("columns", "?hold=1&mouse=1&stress=1", manifest);
  assert(result.done);
  assert.equal(result.failures, 0);
  assert.deepEqual(
    result.reports.map((r) => [r.kind, r.bands]),
    cases.map((s) => [s.kind, s.lines.length]),
  );
  assert.equal(result.physical.length, cases.length);
  for (const row of result.physical) {
    assert.deepEqual(row.mouse, [[], []]);
    assert.deepEqual(row.missing, []);
  }

  const delayed = await run("opening", "?deferFit=1&stress=1&end=1", manifest);
  assert.equal(delayed.failures, 0);
  assert.equal(delayed.reports.length, 1);
  const [opened] = delayed.reports;
  console.log("Delayed layout", JSON.stringify(opened));
  assert(
    opened.fitShift > 860,
    "Previous pages must move the target offscreen",
  );
  assert(Math.abs(opened.openOffset) <= 1, "Saved page must open in view");
  assert(opened.zoomShift > 860, "Zoom must also move the preceding pages");
  assert.equal(opened.pinchDrift.length, 2);
  assert.equal(opened.repeatedRefresh, true);
  assert(
    opened.pinchDrift.every((delta) => Math.abs(delta) <= 1),
    "Repeated pinch steps must retain the same point on the page",
  );
  assert.deepEqual(opened.transitions, result.reports[0].transitions);
  assert.equal(opened.characters, result.reports[0].characters);
  assert.equal(opened.anchors, result.reports[0].anchors);
} finally {
  await rm(dir, { recursive: true, force: true });
}
