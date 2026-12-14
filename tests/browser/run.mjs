import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, webkit } from "playwright";
import { replayProxy } from "./streams.mjs";
import { checkLibraryTitles } from "./library-titles.mjs";
import { checkColumnHeading } from "./column-heading.mjs";

const engine = process.env.FOLIO_BROWSER || "chromium";
const record = process.argv.includes("--record");
const python = process.env.FOLIO_PYTHON || "python3.12";
const home = await mkdtemp(path.join(os.tmpdir(), "folio-browser-"));
const env = { ...process.env, FOLIO_HOME: home };
const received = [];
const pageErrors = [];
let runner,
  browser,
  proxy,
  page,
  logs = "";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
async function freePort() {
  const s = net.createServer();
  const port = await listen(s);
  await new Promise((resolve) => s.close(resolve));
  return port;
}
async function waitForServer(port) {
  for (let i = 0; i < 180; i++) {
    if (runner.exitCode !== null) break;
    try {
      const r = await fetch(
        "http://127.0.0.1:" + port + "/api/library/catalog",
      );
      if (r.ok && (await r.json()).papers.some((paper) => paper.id === "xlj-1"))
        return;
    } catch {}
    await delay(350);
  }
  throw Error("Isolated Folio startup failed: " + logs.slice(-2500));
}

let frames = [];
async function frame(seconds = 0.8) {
  if (!record) return;
  const filename = path.join(home, "frame-" + frames.length + ".png");
  await page.screenshot({ path: filename, animations: "allow" });
  frames.push({ filename, seconds });
}
async function gif(name) {
  if (!record) return;
  const list = path.join(home, "frames.txt");
  const last = frames.at(-1);
  await writeFile(
    list,
    frames
      .map(
        (f) =>
          "file '" + path.basename(f.filename) + "'\nduration " + f.seconds,
      )
      .join("\n") +
      "\nfile '" +
      path.basename(last.filename) +
      "'\n",
  );
  await mkdir("docs/media", { recursive: true });
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-filter_complex",
    "fps=8,scale=1056:-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer",
    "-loop",
    "0",
    "docs/media/" + name + ".gif",
  ]);
  frames = [];
}
async function dragAcrossColumns() {
  const spans = page.locator(".paper-selection [data-line]");
  const a = spans.filter({ hasText: "Keep the last sentence" }).first();
  const b = spans.filter({ hasText: "evidence stays in context" }).first();
  await a.waitFor();
  await b.waitFor();
  assert.notEqual(
    await a.getAttribute("data-col"),
    await b.getAttribute("data-col"),
  );
  await a.scrollIntoViewIfNeeded();
  const start = await a.boundingBox(),
    end = await b.boundingBox();
  const from = [start.x + 1, start.y + start.height * 0.55];
  const to = [end.x + end.width - 1, end.y + end.height * 0.55];
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 15 });
  await frame(0.65);
  await page.mouse.up();
  await page.locator(".translated").waitFor();
  await frame(0.45);
  await page.waitForFunction(() =>
    document.querySelector(".translated")?.textContent.includes("两句"),
  );
  await frame(0.75);
  await page.getByRole("button", { name: "译文批注", exact: true }).waitFor();
  await page.waitForFunction(
    () =>
      !document.querySelector(".output-label .spin") &&
      document.querySelector(".translated")?.textContent.includes("上下文"),
  );
  const selected = received.find((x) => x.translate && x.body.mode !== "title")
    .body.text;
  assert.match(selected, /Keep the last sentence/);
  assert.match(selected, /The next column continues/);
  assert.doesNotMatch(selected, /Figure 1|Original demonstration/);
  await frame(2);
  await gif("column-translation");
}
async function annotations() {
  await frame();
  await page.getByRole("button", { name: "译文批注", exact: true }).click();
  await page.locator(".mark-dialog textarea").waitFor();
  await frame(1.2);
  await page.getByRole("button", { name: "保存到 PDF" }).click();
  const pin = page.locator(".paragraph-index").first();
  await pin.waitFor();
  await frame(1);
  await page.reload();
  await pin.waitFor();
  await page.locator(".tool-rail [aria-label=文档笔记]").click();
  await page.locator(".notes-flow [aria-label=编辑批注]").first().click();
  await page.locator(".mark-dialog").waitFor();
  await frame(1.6);
  await gif("pdf-annotation");
  const marksUrl = "/api/library/papers/xlj-1/marks";
  const persisted = await (await page.request.get(marksUrl)).json();
  assert.equal(persisted.marks.length, 1);
  assert.match(persisted.marks[0].text, /上下文/);
  await page
    .getByRole("button", { name: "删除批注", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await pin.waitFor({ state: "detached" });
  assert.deepEqual((await (await page.request.get(marksUrl)).json()).marks, []);
  await page.keyboard.press("Escape");
  await page.locator(".tool-rail [aria-label=划词翻译]").click();
}
async function selectMeasuredLines(reverse = false, via = null) {
  const spans = page.locator(".paper-selection [data-line]");
  const first = spans.filter({ hasText: "Measured advances" }).first();
  const last = spans.filter({ hasText: "Partial last line" }).first();
  await last.evaluate((el) =>
    el.scrollIntoView({ block: "center", inline: "nearest" }),
  );
  const a = await first.boundingBox(),
    z = await last.boundingBox();
  const start = [a.x + a.width * 0.25, a.y + a.height * 0.55];
  const end = [z.x + z.width * 0.58, z.y + z.height * 0.55];
  assert.ok(
    await page.evaluate(
      ([x, y]) =>
        !!document.elementFromPoint(x, y)?.closest(".paper-selection"),
      reverse ? end : start,
    ),
    "drag starts over a printed line",
  );
  await page.mouse.move(...(reverse ? end : start));
  await page.mouse.down();
  if (via) {
    await page.mouse.move(...via, { steps: 8 });
    assert.equal(
      await page
        .locator(".paragraph-index")
        .evaluate((el) => getComputedStyle(el).pointerEvents),
      "none",
    );
  }
  await page.mouse.move(...(reverse ? start : end), { steps: 12 });
  // WebKit can deliver the last pointer event before selectionchange paints.
  // The previous pointer position can also cover exactly three lines.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const bands = page.locator(".selection-bands rect");
  await page.waitForFunction(
    () => document.querySelectorAll(".selection-bands rect").length === 3,
    null,
    { timeout: 12000 },
  );
  const rows = await bands.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.right, r.bottom];
    }),
  );
  assert.ok(
    Math.abs(rows[0][2] - rows[1][2]) < 1,
    "justified rows should share a right edge",
  );
  assert.ok(
    rows[0][0] > rows[1][0] + 5 && rows[2][2] < z.x + z.width - 3,
    "keep partial endpoints",
  );
  assert.ok(
    rows[0][3] <= rows[1][1] && rows[1][3] <= rows[2][1],
    "adjacent lines should not overpaint",
  );
  assert.equal(
    await first.evaluate(
      (el) => getComputedStyle(el, "::selection").backgroundColor,
    ),
    "rgba(0, 0, 0, 0)",
  );
  await page.mouse.up();
}

async function marginalNotes() {
  const sample = "页边核对";
  await selectMeasuredLines();
  await page.getByRole("button", { name: "写批注", exact: true }).click();
  await page.locator(".mark-dialog textarea").fill(sample);
  await page.getByRole("button", { name: "保存到 PDF" }).click();
  const note = page.locator(".paragraph-index");
  await note.waitFor();
  await page.reload();
  await note.waitFor();
  assert.equal((await note.textContent()).trim(), "1");
  assert.equal(
    await page.locator(".margin-entry .note-copy").textContent(),
    sample,
  );
  await page.locator(".paper-selection [data-line]").first().waitFor();
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector(".zoom-val")?.textContent.includes("115") &&
      !!document.querySelector('.paper-selection[data-zoom="115"] [data-line]'),
  );
  await page
    .locator(".paper-selection [data-line]")
    .filter({ hasText: "Partial last line" })
    .first()
    .evaluate((el) =>
      el.scrollIntoView({ block: "center", inline: "nearest" }),
    );
  await page.locator(".continuous").evaluate((el) => {
    el.scrollLeft = 0;
  });
  const box = await note.boundingBox(),
    via = [box.x + box.width / 2, box.y + box.height / 2];
  assert.ok(via[0] > 0 && via[1] < 850);
  assert.equal(
    await note.evaluate((el) => getComputedStyle(el).pointerEvents),
    "none",
  );
  const [req] = await Promise.all([
    page.waitForRequest(
      (r) => r.url().endsWith("/api/reader/translate") && r.method() === "POST",
    ),
    selectMeasuredLines(true, via),
  ]);
  const text = req.postDataJSON().text;
  assert.match(text, /7, 53/);
  assert.doesNotMatch(text, /页边核对/);
  const copied = await page.locator(".continuous").evaluate((host) => {
    const data = new DataTransfer();
    host.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, clipboardData: data }),
    );
    return data.getData("text/plain");
  });
  assert.equal(copied, text);
  assert.equal(await page.locator(".pdf-note-pin").count(), 0);
  await page.locator(".tool-rail [aria-label=文档笔记]").click();
  await page.locator(".notes-flow [aria-label=编辑批注]").first().click();
  await page
    .locator(".mark-dialog textarea")
    .fill("长批注需要打开全文查看。".repeat(5));
  await page.getByRole("button", { name: "保存到 PDF" }).click();
  await page
    .locator(".notes-flow .note-copy")
    .filter({ hasText: "长批注需要打开全文查看。" })
    .waitFor();
  await page.locator(".notes-flow [aria-label=编辑批注]").first().click();
  await page.getByLabel("页边显示").uncheck();
  await page.getByRole("button", { name: "保存到 PDF" }).click();
  await note.waitFor({ state: "detached" });
  await page.locator(".tool-rail [aria-label=划词翻译]").click();
  await page.locator(".pdf-note-pin").first().click();
  await page.getByRole("button", { name: "删除批注", exact: true }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await page.locator(".pdf-note-pin").waitFor({ state: "detached" });
}

async function diagram() {
  await page.locator(".toast").waitFor({ state: "hidden" });
  await page.locator(".tool-rail button").first().click();
  await page
    .locator(".composer textarea")
    .fill("用流程图说明这篇文章建议的阅读方法。");
  await frame(0.85);
  await page.getByRole("button", { name: "发送问题" }).click();
  await page.locator(".message.assistant h2").waitFor();
  await frame(0.8);
  const figure = page.locator("figure[data-render-state=ready]");
  await figure.locator("svg .node").first().waitFor();
  await frame(1);
  await page
    .getByRole("button", { name: "停止生成" })
    .waitFor({ state: "detached" });
  assert.equal(await figure.locator("svg .node").count(), 3);
  assert.ok((await figure.locator(".flowchart-link").count()) >= 2);
  assert.ok((await figure.boundingBox()).height > 70);
  await frame(2.1);
  await figure.getByRole("button", { name: "放大图表" }).click();
  await page.locator("dialog[open] svg.flowchart").waitFor();
  await frame(1.6);
  await page.keyboard.press("Escape");
  await gif("assistant-diagram");
}

async function scrollWhileStreaming() {
  await page.locator(".composer textarea").fill("长回答滚动回归");
  await page.getByRole("button", { name: "发送问题" }).click();
  await page.waitForFunction(() =>
    document
      .querySelector(".message.assistant:last-child")
      ?.innerText.includes("第 9 处证据"),
  );
  const log = page.locator(".chat-log");
  await log.evaluate((el) => el.scrollTo(0, 10));
  await page.getByRole("button", { name: "回到最新" }).waitFor();
  const position = await log.evaluate((el) => el.scrollTop);
  await page
    .getByRole("button", { name: "停止生成" })
    .waitFor({ state: "detached" });
  assert.ok(
    Math.abs((await log.evaluate((el) => el.scrollTop)) - position) < 2,
    "incoming chunks moved the reader",
  );
  await page.getByRole("button", { name: "回到最新" }).click();
  assert.ok(
    await log.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 5,
    ),
  );
}

try {
  const web = await freePort(),
    api = await freePort();
  execFileSync(python, ["scripts/folio.py", "init"], { env });
  const config = path.join(home, "reader.env");
  await writeFile(
    config,
    (await readFile(config, "utf8"))
      .replace(":17322", ":" + api)
      .replace("FOLIO_PORT=17321", "FOLIO_PORT=" + web),
  );
  execFileSync(python, ["tests/browser/fixture.py", home]);
  runner = spawn(python, ["scripts/folio.py", "start", "--checkout"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  runner.stdout.on("data", (chunk) => {
    logs = (logs + chunk).slice(-8000);
  });
  runner.stderr.on("data", (chunk) => {
    logs = (logs + chunk).slice(-8000);
  });
  await waitForServer(web);
  proxy = replayProxy(web, received);
  const baseURL = "http://127.0.0.1:" + (await listen(proxy));
  browser = await { chromium, webkit }[engine].launch();
  page = await browser.newPage({
    baseURL,
    viewport: { width: 1344, height: 850 },
    deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.goto("/");
  await page.click('button[aria-label="详细表格"]');
  await page.route("https://api.crossref.org/works/**", (route) =>
    route.fulfill({
      json: {
        message: {
          DOI: "10.5555/folio-fixture",
          abstract:
            "<jats:title>Abstract</jats:title><jats:p>Postings belong to an <jats:italic>inverted index</jats:italic>.</jats:p>",
        },
      },
    }),
  );
  for (const [name, abstract] of [
    [
      "Index maintenance in streams",
      "Streams here are updates to a search index. We update the posting lists incrementally.",
    ],
    ["Reading across columns", ""],
    ["Postings in context", "Postings belong to an inverted index."],
  ]) {
    const row = page.locator(".paper-row").filter({
      has: page.getByRole("checkbox", { name: "选中：" + name, exact: true }),
    });
    await row.getByRole("button", { name: "翻译标题" }).click();
    await row.getByText("示例译名", { exact: true }).waitFor();
    assert.deepEqual(received.at(-1).body, {
      mode: "title",
      text: name,
      abstract,
      language: "简体中文",
    });
  }
  const translatedRow = page
    .locator(".paper-row")
    .filter({ hasText: "Postings in context" });
  await translatedRow.getByRole("button", { name: /更多操作/ }).click();
  const retry = page.waitForRequest((request) =>
    request.url().endsWith("/api/reader/translate"),
  );
  await translatedRow.getByRole("button", { name: "重新翻译标题" }).click();
  assert.equal(
    (await retry).postDataJSON().abstract,
    "Postings belong to an inverted index.",
  );
  await translatedRow.getByText("示例译名", { exact: true }).waitFor();
  await checkLibraryTitles(page);
  await page.locator(".paper-selection [data-line]").first().waitFor();
  await frame(1);
  await dragAcrossColumns();
  await annotations();
  await marginalNotes();
  await diagram();
  await scrollWhileStreaming();
  await checkColumnHeading(page);
  console.log(
    engine +
      ": line geometry, cross-column translation, margin notes, PDF changes and streamed Mermaid passed",
  );
} catch (error) {
  console.error(error);
  if (page) {
    try {
      const diag = await page.evaluate(() => {
        const sel = window.getSelection();
        const host = document.querySelector(".continuous");
        const layer = document.querySelector(".paper-selection");
        const note = document.querySelector(".paragraph-index");
        const rects = [
          ...document.querySelectorAll(".selection-bands rect"),
        ].map((el) => {
          const r = el.getBoundingClientRect();
          return [
            Math.round(r.x),
            Math.round(r.y),
            Math.round(r.right),
            Math.round(r.bottom),
          ];
        });
        return {
          zoomVal: document.querySelector(".zoom-val")?.textContent?.trim(),
          dataZoom: layer?.getAttribute("data-zoom"),
          selectingText: host?.classList.contains("selecting-text"),
          bandsCount: rects.length,
          bands: rects,
          sel: sel
            ? {
                rangeCount: sel.rangeCount,
                isCollapsed: sel.isCollapsed,
                text: sel.toString().slice(0, 120),
              }
            : null,
          scroll: host
            ? {
                top: Math.round(host.scrollTop),
                left: Math.round(host.scrollLeft),
                cw: host.clientWidth,
                ch: host.clientHeight,
                sw: host.scrollWidth,
                sh: host.scrollHeight,
              }
            : null,
          note: note
            ? {
                pe: getComputedStyle(note).pointerEvents,
                box: note.getBoundingClientRect().toJSON(),
              }
            : null,
        };
      });
      console.error(
        "DIAG:",
        JSON.stringify({
          pageErrors,
          receivedCount: received.length,
          diag,
        }),
      );
    } catch {}
    console.error((await page.locator("body").innerText()).slice(-1800));
  }
  throw error;
} finally {
  await browser?.close();
  proxy?.closeAllConnections();
  proxy?.close();
  if (runner && runner.exitCode === null) {
    const exit = once(runner, "exit");
    runner.kill("SIGTERM");
    await exit;
  }
  await rm(home, { recursive: true, force: true });
}
