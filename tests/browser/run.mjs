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

const engine = process.env.FOLIO_BROWSER || "chromium";
const record = process.argv.includes("--record");
const python = process.env.FOLIO_PYTHON || "python3.12";
const home = await mkdtemp(path.join(os.tmpdir(), "folio-browser-"));
const env = { ...process.env, FOLIO_HOME: home };
const received = [];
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
      const r = await fetch("http://127.0.0.1:" + port);
      if (r.ok && (await r.text()).includes("Reading across columns")) return;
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
  const selected = received.find((x) => x.translate).body.text;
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
  const pin = page.locator(".pdf-note-pin").first();
  await pin.waitFor();
  await frame(1);
  await page.reload();
  await pin.waitFor();
  await pin.click();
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
  await page.goto("/#read/xlj-1");
  await page.locator(".paper-selection [data-line]").first().waitFor();
  await frame(1);
  await dragAcrossColumns();
  await annotations();
  await diagram();
  await scrollWhileStreaming();
  console.log(
    engine +
      ": cross-column translation, embedded note reload/delete, streamed Mermaid passed",
  );
} catch (error) {
  if (page)
    console.error((await page.locator("body").innerText()).slice(-1800));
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
