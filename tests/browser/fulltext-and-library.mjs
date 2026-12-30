/**
 * Comprehensive real-browser E2E test suite verifying:
 * 1. Full-text translation stays in PDF view with zero layout jitter while streaming,
 *    then automatically switches to Split view only after 100% completion.
 * 2. Selection translation ("划词翻译") is hidden and fires ZERO API calls once
 *    in full-text translated views, and returns when switching back to original PDF.
 * 3. Sentence-level PDF <-> Markdown bidirectional alignment (center focus + EN/ZH bar).
 * 4. Instant cache reuse across view switches and full page reload + cancel/resume flow.
 * 5. Library multi-view: customizable table columns, tags, batch tags, smart tag AND
 *    collections, bidirectional paper relations, interactive Relation Graph, and
 *    EasyScholar config/badge/cache lifecycle.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const PORT = 17569;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SCREENSHOT_DIR = process.env.FOLIO_E2E_SCREENSHOTS || "";
if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Demo Rust runtime failed to start");
}

async function shot(page, name) {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, name) });
}

const server = spawn(
  "uv",
  [
    "run",
    "--python",
    "3.12",
    "--with",
    "pypdf",
    "--with",
    "reportlab",
    "python",
    "tests/rust_backend.py",
    "--demo",
    String(PORT),
  ],
  {
    cwd: process.cwd(),
    env: {
      ...process.env,
      FOLIO_DEMO_SLOW_FULLTEXT: "1",
    },
    stdio: "pipe",
    detached: true,
  },
);

const pageErrors = [];
const translateCalls = [];

try {
  await waitHealth();

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("request", (req) => {
    if (
      req.url().includes("/api/reader/translate") &&
      req.method() === "POST"
    ) {
      let body = {};
      try {
        body = JSON.parse(req.postData() || "{}");
      } catch {}
      translateCalls.push({
        mode: body.mode || "selection",
        time: Date.now(),
      });
    }
  });

  await page.goto(BASE_URL, { waitUntil: "networkidle" });
  await page.waitForSelector(".paper-row", { timeout: 15000 });

  /* -------------------------------------------------------------------- */
  /* 1. Library: EasyScholar Settings UI, Custom Table, Tags & Smart Views */
  /* -------------------------------------------------------------------- */
  console.log("1/6 Verifying EasyScholar settings & custom table columns...");
  await page.getByRole("button", { name: "系统设置" }).click();
  await page.getByRole("button", { name: "文献库与路线图" }).click();
  const keyInput = page.getByLabel("EasyScholar SecretKey");
  await keyInput.fill("mock-es-secret");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.waitForTimeout(400);
  // SecretKey input must clear and never be leaked into public config
  assert.equal(await keyInput.inputValue(), "");
  const cfgResp = await page.evaluate(async () => {
    const r = await fetch("/api/library/easyscholar/config");
    return r.json();
  });
  assert.equal(cfgResp.configured, true);
  assert.equal(cfgResp.enabled, true);
  assert.equal("secretKey" in cfgResp, false);
  await page.getByRole("button", { name: "关闭设置" }).click();

  // Switch to Customizable Table View
  await page.getByRole("button", { name: "详细表格" }).click();
  await page.waitForSelector(".native-table.custom-table", { timeout: 5000 });

  // Open Column Picker, enable 关联 & 备注 + bilingual subtitle
  await page.getByRole("button", { name: "自定义表格列" }).click();
  await page.locator(".col-picker-check", { hasText: "关联" }).click();
  await page.locator(".col-picker-check", { hasText: "备注" }).click();
  await page.locator(".col-bilingual-toggle").click();
  await page.keyboard.press("Escape");

  // Verify table geometry: header & rows exist and title column is visible (not shifted offscreen)
  const tableRect = await page.evaluate(() => {
    const firstTitle = document
      .querySelector(".custom-table .native-paper-title")
      ?.getBoundingClientRect();
    const scroller = document
      .querySelector(".table-scroller")
      ?.getBoundingClientRect();
    return {
      firstTitleLeft: firstTitle?.left ?? -1,
      firstTitleWidth: firstTitle?.width ?? 0,
      scrollerLeft: scroller?.left ?? -1,
    };
  });
  assert.ok(
    tableRect.firstTitleWidth >= 180,
    `Expected visible title column width >= 180px, got ${tableRect.firstTitleWidth}`,
  );
  assert.ok(
    tableRect.firstTitleLeft >= tableRect.scrollerLeft,
    "First title column should sit cleanly inside table scroller",
  );

  // Tag papers & create bidirectional manual link via Inspector
  await page.locator(".table-tag-add-btn").first().click();
  await page.waitForSelector(".paper-inspector-dialog", { timeout: 5000 });
  const tagInput = page.locator(
    '.paper-inspector-dialog input[aria-label="添加标签"]',
  );
  await tagInput.fill("精读, Transformer");
  await tagInput.press("Enter");
  await page.getByRole("button", { name: "+ 关联论文" }).click();
  await page.locator(".pme-link-cand").first().click();
  await page
    .locator(".paper-inspector-dialog .pme-remark")
    .fill("核心双栏验证论文");
  await page.locator(".paper-inspector-dialog .pme-remark").blur();
  await page
    .locator(".paper-inspector-dialog")
    .getByRole("button", { name: "完成" })
    .click();

  // Batch tag: check first 2 rows and apply shared tag "Baseline"
  const rowChecks = page.locator('.paper-row input[type="checkbox"]');
  await rowChecks.nth(0).check();
  await rowChecks.nth(1).check();
  await page.getByRole("button", { name: "打标签" }).click();
  await page.locator(".tag-modal-input").fill("Baseline");
  await page.getByRole("button", { name: "添加标签" }).click();
  await page.waitForTimeout(200);

  // Create Smart Tag Collection matching ALL of ("精读" AND "Baseline") -> should match 1 paper!
  await page.getByRole("button", { name: "新建智能标签合集" }).click();
  await page.locator(".tag-modal-input").fill("核心基线合集");
  await page.locator(".tag-pick-chip", { hasText: "精读" }).click();
  await page.locator(".tag-pick-chip", { hasText: "Baseline" }).click();
  await page.getByRole("button", { name: "创建合集" }).click();
  await page.waitForTimeout(200);

  // Click the smart tag collection -> must filter down to exactly 1 matching paper
  await page
    .locator(".tag-sidebar-section button.nav-item", {
      hasText: "核心基线合集",
    })
    .click();
  assert.equal(await page.locator(".paper-row").count(), 1);

  // Return to all papers
  await page
    .locator("aside.sidebar button.nav-item", { hasText: "我的文献" })
    .click();
  assert.ok((await page.locator(".paper-row").count()) >= 2);

  /* -------------------------------------------------------------------- */
  /* 2. Interactive Relation Graph (High-DPI Canvas 2D + Barnes-Hut)      */
  /* -------------------------------------------------------------------- */
  console.log("2/6 Verifying interactive Relation Graph & inspector...");
  await page.getByRole("button", { name: "关系图谱" }).click();
  await page.waitForSelector(
    '.relation-graph-shell canvas.rg-canvas[data-layout-ready="true"]',
    {
      timeout: 8000,
    },
  );
  assert.equal(
    await page.locator(".relation-graph-shell svg.rg-svg").count(),
    0,
    "Relation Graph must render on Canvas 2D without heavy SVG DOM",
  );
  assert.equal(
    await page.locator("canvas.rg-canvas").getAttribute("data-manual-edges"),
    "1",
    "Manual bidirectional edge should be present in graph",
  );

  // Toggle manual legend off -> manual edges become 0, then back on -> 1
  await page.locator(".rg-legend-toggle.is-manual").click();
  assert.equal(
    await page.locator("canvas.rg-canvas").getAttribute("data-manual-edges"),
    "0",
  );
  await page.locator(".rg-legend-toggle.is-manual").click();
  assert.equal(
    await page.locator("canvas.rg-canvas").getAttribute("data-manual-edges"),
    "1",
  );

  // Search a paper node & focus it -> inspector opens cleanly on Canvas 2D
  await page.locator(".rg-search input").fill("Reading across columns");
  await page.locator(".rg-search input").press("Enter");
  await page.waitForSelector(".rg-inspector", { timeout: 5000 });
  await page.waitForTimeout(200);
  await shot(page, "e2e-relation-graph.png");

  // Enter local Ego-Graph focus mode and exit cleanly
  await page.locator('.rg-inspector button[aria-label="局部关联聚焦"]').click();
  await page.waitForSelector(".rg-ego-pill", { timeout: 3000 });
  await page.locator(".rg-ego-back").click();
  assert.equal(await page.locator(".rg-ego-pill").count(), 0);

  /* -------------------------------------------------------------------- */
  /* 3. Full-Text Translation: ZERO Premature Split, ZERO Jitter          */
  /* -------------------------------------------------------------------- */
  console.log(
    "3/6 Verifying full-text translation waits until completion with zero PDF jitter...",
  );
  await page.locator(".rg-open-paper-btn").click();
  await page.waitForSelector(".pdf-stage .page .textLayer span", {
    timeout: 15000,
  });

  // Confirm focused reading header:
  // - Single unified "全文翻译" button (no separate 左右对照 / 逐段对照 header buttons)
  // - NO global 搜索文献 or 系统设置 in reading header
  // - NO redundant bottom 全文译 button
  assert.equal(
    await page.locator('.app-header button[aria-label="全文翻译"]').count(),
    1,
    "Reading header must show a single unified 全文翻译 button",
  );
  assert.equal(
    await page
      .locator('.app-header button[aria-label="左右对照全文翻译"]')
      .count(),
    0,
  );
  assert.equal(
    await page.locator('.app-header button[aria-label="逐段中英对照"]').count(),
    0,
  );
  assert.equal(await page.locator(".app-header .header-search").count(), 0);
  assert.equal(await page.locator(".app-header .head-settings-btn").count(), 0);
  assert.equal(
    await page.locator('.doc-tools button[data-caption="全文译"]').count(),
    0,
  );

  // Verify 文档批注 search input has NO weird double border!
  await page.locator('.doc-tools button[aria-label="文档批注"]').click();
  await page.waitForSelector(".mark-dialog .mark-filter label input", {
    timeout: 5000,
  });
  const markInputStyle = await page.evaluate(() => {
    const inp = document.querySelector(".mark-dialog .mark-filter label input");
    if (!inp) return null;
    const cs = getComputedStyle(inp);
    return {
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth,
      outlineStyle: cs.outlineStyle,
    };
  });
  assert.equal(markInputStyle?.borderTopWidth, "0px");
  assert.equal(markInputStyle?.borderBottomWidth, "0px");
  await shot(page, "e2e-mark-dialog.png");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  // Confirm initially in PDF view with 划词翻译 panel visible
  assert.equal(
    await page.locator("section.document").getAttribute("data-view"),
    "pdf",
  );
  assert.equal(await page.locator(".assistant-panel").isVisible(), true);

  const beforePdfBox = await page.locator(".pdf-stage").boundingBox();
  assert.ok(beforePdfBox && beforePdfBox.width > 500);

  // Click unified "全文翻译" -> must stay in "pdf" view and show progress banner with clean product copy!
  await page.locator('.app-header button[aria-label="全文翻译"]').click();
  await page.waitForSelector(".fulltext-progress-banner", { timeout: 5000 });
  const bannerText = await page
    .locator(".fulltext-progress-banner")
    .textContent();
  assert.ok(
    !bannerText?.includes("避免排版跳动"),
    "Progress banner must not contain defensive/process copy",
  );
  await shot(page, "e2e-translating-banner.png");

  // Sample layout over 600ms while slow mock streaming runs -> assert NO premature split & 0px PDF shift!
  const midSamples = [];
  for (let i = 0; i < 4; i++) {
    const view = await page
      .locator("section.document")
      .getAttribute("data-view");
    const reflowCount = await page.locator(".reflow-pane").count();
    const box = await page.locator(".pdf-stage").boundingBox();
    midSamples.push({ view, reflowCount, width: box?.width, x: box?.x });
    if (view === "split") break;
    await page.waitForTimeout(120);
  }
  assert.equal(
    midSamples[0].view,
    "pdf",
    "Must stay in PDF view while full-text translation is still running",
  );
  assert.equal(
    midSamples[0].reflowCount,
    0,
    "Reflow pane must NOT mount before translation finishes",
  );
  for (const s of midSamples.filter((m) => m.view === "pdf")) {
    assert.ok(
      Math.abs((s.width ?? 0) - beforePdfBox.width) < 1 &&
        Math.abs((s.x ?? 0) - beforePdfBox.x) < 1,
      `PDF stage jittered during background translation: ${JSON.stringify(s)} vs ${JSON.stringify(beforePdfBox)}`,
    );
  }

  // Wait for 100% completion -> automatic switch to Split view!
  await page.waitForSelector(
    'section.document[data-view="split"] .reflow-pane',
    {
      timeout: 20000,
    },
  );
  assert.equal(
    await page.locator(".fulltext-progress-banner").count(),
    0,
    "Progress banner must disappear once split view opens",
  );
  assert.equal(
    await page.locator(".rf-shimmer").count(),
    0,
    "No unfinished shimmer placeholders should appear once split view opens",
  );
  const topbarBox = await page.locator(".rf-topbar").boundingBox();
  assert.ok(
    topbarBox && topbarBox.height <= 52,
    `Reflow topbar should stay single-row (<=52px), got ${topbarBox?.height}px`,
  );

  // Measure 12 consecutive animation frames in Split view to verify 0px vertical jitter!
  const maxSplitJitter = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const scroller = document.querySelector(".rf-scroll");
        const firstPara = document.querySelector(".rf-paragraph");
        if (!scroller || !firstPara) return resolve(-1);
        const startTop = firstPara.getBoundingClientRect().top;
        const startScroll = scroller.scrollTop;
        let maxDiff = 0;
        let frames = 0;
        const step = () => {
          frames++;
          const curTop = firstPara.getBoundingClientRect().top;
          maxDiff = Math.max(
            maxDiff,
            Math.abs(curTop - startTop),
            Math.abs(scroller.scrollTop - startScroll),
          );
          if (frames >= 12) return resolve(maxDiff);
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
  assert.equal(
    maxSplitJitter,
    0,
    `Expected 0px jitter in Split view after reveal, got ${maxSplitJitter}px`,
  );

  /* -------------------------------------------------------------------- */
  /* 4. No Selection Translation ("划词翻译") After Full-Text Translation  */
  /* -------------------------------------------------------------------- */
  console.log(
    "4/6 Verifying 划词翻译 is hidden and fires 0 API calls in Split view...",
  );
  // Right assistant panel must have auto-closed when entering Split view
  assert.equal(
    await page.locator(".assistant-panel").isVisible(),
    false,
    "Assistant panel showing 划词翻译 must auto-close after full-text translation opens",
  );
  // Dock must NOT contain 划词翻译 button in Split view
  assert.equal(
    await page.locator('.reader-dock button[aria-label="划词翻译"]').count(),
    0,
    "Dock must hide 划词翻译 in Split view",
  );

  // Select a sentence on the left PDF -> verify:
  // (a) ZERO selection-translate API calls
  // (b) SelectionToolbar hides 翻译 & 自动译
  // (c) Markdown highlights & centers exact sentence + shows EN/ZH bar
  const selectionCallsBefore = translateCalls.filter(
    (c) => c.mode !== "blocks",
  ).length;
  const spanBox = await page.evaluate(() => {
    const spans = Array.from(
      document.querySelectorAll(".pdf-stage .page .textLayer span"),
    );
    const target =
      spans.find((s) => (s.textContent || "").trim().length > 24) || spans[0];
    if (!target) return null;
    const r = target.getBoundingClientRect();
    return { x: r.left, y: r.top + r.height / 2, width: r.width };
  });
  assert.ok(spanBox);
  await page.mouse.move(spanBox.x + 2, spanBox.y);
  await page.mouse.down();
  await page.mouse.move(
    spanBox.x + Math.min(spanBox.width - 2, 260),
    spanBox.y,
    {
      steps: 10,
    },
  );
  await page.mouse.up();
  await page.waitForSelector(".rf-align-hit", { timeout: 5000 });
  await page.waitForTimeout(450);

  // Bottom align drawer must NOT exist (clean NeoRead-like inline highlight only),
  // and document must flow naturally without blocky page-divider bars or paragraph cards!
  assert.equal(
    await page.locator(".rf-align-bar").count(),
    0,
    "Bottom .rf-align-bar drawer must be removed",
  );
  assert.equal(
    await page.locator(".rf-page-divider").count(),
    0,
    "Document must flow seamlessly without page divider bars",
  );
  const paraBlockStyle = await page.evaluate(() => {
    const el = document.querySelector(".rf-paragraph");
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, padTop: cs.paddingTop };
  });
  assert.equal(paraBlockStyle?.padTop, "0px");
  assert.equal(
    await page
      .locator(".rf-align-hit")
      .first()
      .getAttribute("data-align-source"),
    "pdf",
  );

  const selectionCallsAfter = translateCalls.filter(
    (c) => c.mode !== "blocks",
  ).length;
  assert.equal(
    selectionCallsAfter,
    selectionCallsBefore,
    "Selecting PDF text in Split view must trigger ZERO selection-translation API calls",
  );
  assert.equal(
    await page
      .locator('.selection-toolbar button[aria-label="翻译选段"]')
      .count(),
    0,
    "SelectionToolbar must hide 翻译选段 in Split view",
  );
  assert.equal(
    await page
      .locator('.selection-toolbar button[aria-label="划词自动翻译"]')
      .count(),
    0,
    "SelectionToolbar must hide 划词自动翻译 in Split view",
  );
  assert.ok(
    (await page.locator(".rf-align-hit").count()) >= 1,
    "Matched translated sentence must be highlighted in Markdown",
  );
  // KaTeX math MUST stay rendered inside the highlighted sentence (never raw $x_i$!)
  const alignMathCheck = await page.evaluate(() => {
    const hits = Array.from(document.querySelectorAll(".rf-align-hit"));
    const katexCount = hits.reduce(
      (sum, el) => sum + el.querySelectorAll(".katex").length,
      0,
    );
    const rawDollar = hits.some((el) => /\$[^$]+\$/.test(el.textContent || ""));
    return { katexCount, rawDollar };
  });
  assert.ok(
    alignMathCheck.katexCount >= 1,
    `Expected KaTeX rendered inside .rf-align-hit, got ${JSON.stringify(alignMathCheck)}`,
  );
  assert.equal(
    alignMathCheck.rawDollar,
    false,
    "Highlighting a sentence must NEVER revert inline math to raw $...$",
  );
  // Verify continuous proportional scroll sync: small incremental scrolls on left PDF
  // smoothly move right Markdown on EVERY step (no integer page-by-page jumping!).
  await page.waitForTimeout(700); // wait past focus-scroll lock
  const syncSteps = await page.evaluate(async () => {
    const pdf = document.querySelector(".pdf-stage .canvas-area");
    const rf = document.querySelector(".reflow-pane .rf-scroll");
    if (!pdf || !rf) return null;
    const waitFrames = () =>
      new Promise((r) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(r, 40)),
        ),
      );
    pdf.scrollTop = 0;
    await waitFrames();
    const out = [{ pdf: pdf.scrollTop, rf: rf.scrollTop }];
    for (const delta of [120, 240, 380]) {
      pdf.scrollTop = delta;
      pdf.dispatchEvent(new Event("scroll"));
      await waitFrames();
      out.push({ pdf: pdf.scrollTop, rf: rf.scrollTop });
    }
    return {
      out,
      rfScrollable: rf.scrollHeight > rf.clientHeight + 20,
      pdfScrollable: pdf.scrollHeight > pdf.clientHeight + 20,
    };
  });
  assert.ok(syncSteps, "Scroll containers must exist");
  if (syncSteps.rfScrollable && syncSteps.pdfScrollable) {
    assert.ok(
      syncSteps.out[1].rf > syncSteps.out[0].rf &&
        syncSteps.out[2].rf > syncSteps.out[1].rf &&
        syncSteps.out[3].rf > syncSteps.out[2].rf,
      `Expected continuous proportional right-pane scroll on small PDF increments, got ${JSON.stringify(syncSteps.out)}`,
    );
  }
  await shot(page, "e2e-split-clean-no-selection-pane.png");

  /* -------------------------------------------------------------------- */
  /* 5. Reverse Selection-Only Locate, Bilingual Switch, Cache & Reload   */
  /* -------------------------------------------------------------------- */
  console.log(
    "5/6 Verifying selection-only Markdown->PDF locate, Bilingual view, and instant cache reload...",
  );
  // 5a. Plain single-click on a translated paragraph in Markdown MUST NOT trigger
  // reverse locate/alignment and MUST NOT scroll either pane (it only clears prior align).
  const clickTarget = page.locator(".rf-paragraph .rf-trans").nth(3);
  await clickTarget.scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  const scrollBeforeClick = await page.evaluate(() => {
    const rf = document.querySelector(".reflow-pane .rf-scroll");
    const pdf = document.querySelector(".pdf-stage .canvas-area");
    if (!rf || !pdf) return { rf: 0, pdf: 0 };
    const bumped = Math.min(
      Math.max(rf.scrollTop, 90),
      Math.max(0, rf.scrollHeight - rf.clientHeight),
    );
    rf.scrollTop = bumped;
    return { rf: rf.scrollTop, pdf: pdf.scrollTop };
  });
  await page.waitForTimeout(220);
  const targetGeo = await page.evaluate(() => {
    const rf = document.querySelector(".reflow-pane .rf-scroll");
    if (!rf) return null;
    const box = rf.getBoundingClientRect();
    const paras = Array.from(
      document.querySelectorAll(".rf-paragraph .rf-trans"),
    );
    const idx = paras.findIndex((p) => {
      const r = p.getBoundingClientRect();
      return (
        r.top >= box.top + 30 &&
        r.bottom <= box.bottom - 30 &&
        (p.textContent || "").trim().length >= 16
      );
    });
    const chosen = paras[idx >= 0 ? idx : 2];
    if (!chosen) return null;
    const walker = document.createTreeWalker(chosen, NodeFilter.SHOW_TEXT);
    let textNode = null;
    let cur = walker.nextNode();
    while (cur) {
      if (
        !cur.parentElement?.closest(".katex") &&
        (cur.data || "").trim().length >= 8
      ) {
        textNode = cur;
        break;
      }
      cur = walker.nextNode();
    }
    if (!textNode) return null;
    const text = textNode.data;
    const startIdx = Math.min(2, Math.max(0, text.length - 6));
    const endIdx = Math.min(text.length, startIdx + 6);
    const range = document.createRange();
    range.setStart(textNode, startIdx);
    range.setEnd(textNode, endIdx);
    const rects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 4 && r.height > 4,
    );
    const r = rects[0] || range.getBoundingClientRect();
    return {
      idx: idx >= 0 ? idx : 2,
      startX: r.left + 1,
      endX: r.right - 1,
      y: r.top + r.height / 2,
      expectedSnippet: text.slice(startIdx, endIdx).trim(),
    };
  });
  assert.ok(targetGeo, "Expected a visible translated paragraph to test");
  const pdfScrollJustBeforeClick = await page.evaluate(() => {
    const pdf = document.querySelector(".pdf-stage .canvas-area");
    return pdf ? pdf.scrollTop : -1;
  });
  await page.locator(".rf-paragraph .rf-trans").nth(targetGeo.idx).click();
  await page.waitForTimeout(350);
  assert.equal(
    await page.locator('.rf-align-hit[data-align-source="markdown"]').count(),
    0,
    "Plain single-click in right Markdown must NOT trigger reverse PDF alignment",
  );
  const scrollAfterPlainClick = await page.evaluate(() => {
    const rf = document.querySelector(".reflow-pane .rf-scroll");
    const pdf = document.querySelector(".pdf-stage .canvas-area");
    return { rf: rf ? rf.scrollTop : -1, pdf: pdf ? pdf.scrollTop : -1 };
  });
  assert.ok(
    Math.abs(scrollAfterPlainClick.rf - scrollBeforeClick.rf) <= 2,
    `Plain click in Markdown must not scroll right pane (before=${scrollBeforeClick.rf}, after=${scrollAfterPlainClick.rf})`,
  );
  assert.ok(
    Math.abs(scrollAfterPlainClick.pdf - pdfScrollJustBeforeClick) <= 2,
    `Plain click in Markdown must not scroll left PDF (before=${pdfScrollJustBeforeClick}, after=${scrollAfterPlainClick.pdf})`,
  );

  // 5b. Drag-selecting ("划线") text in right Markdown MUST activate reverse alignment,
  // keep right Markdown scroll rock-steady, AND preserve the native text selection for copy.
  await page.mouse.move(targetGeo.startX, targetGeo.y);
  await page.mouse.down();
  await page.mouse.move(targetGeo.endX, targetGeo.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const dragDiag = await page.evaluate(() => {
    const sel = window.getSelection();
    const hits = Array.from(document.querySelectorAll(".rf-align-hit")).map(
      (el) => ({
        src: el.getAttribute("data-align-source"),
        text: (el.textContent || "").slice(0, 40),
      }),
    );
    return {
      selText: sel ? sel.toString() : "",
      isCollapsed: sel ? sel.isCollapsed : true,
      rangeCount: sel ? sel.rangeCount : 0,
      hits,
    };
  });
  assert.ok(
    dragDiag.hits.some((h) => h.src === "markdown"),
    `Expected .rf-align-hit[data-align-source="markdown"] after drag; targetGeo=${JSON.stringify(targetGeo)}, dragDiag=${JSON.stringify(dragDiag)}`,
  );
  await page.waitForTimeout(450);
  assert.equal(
    await page
      .locator(".rf-align-hit")
      .first()
      .getAttribute("data-align-source"),
    "markdown",
  );
  const afterDragState = await page.evaluate(() => {
    const rf = document.querySelector(".reflow-pane .rf-scroll");
    const sel = window.getSelection();
    return {
      rfScroll: rf ? rf.scrollTop : -1,
      selectedText: sel ? sel.toString().trim() : "",
      isCollapsed: sel ? sel.isCollapsed : true,
    };
  });
  assert.ok(
    Math.abs(afterDragState.rfScroll - scrollBeforeClick.rf) <= 4,
    `Drag-selecting in right Markdown must NOT jump/yank right pane scroll (before=${scrollBeforeClick.rf}, after=${afterDragState.rfScroll})`,
  );
  assert.ok(
    !afterDragState.isCollapsed && afterDragState.selectedText.length >= 2,
    `Drag-selecting in right Markdown must preserve native selection for copy, got ${JSON.stringify(afterDragState)}`,
  );

  // 5c. Clicking once inside the paragraph after selection dismisses the highlight cleanly without jumping.
  await page.mouse.click(targetGeo.startX + 2, targetGeo.y);
  await page.waitForTimeout(250);
  assert.equal(
    await page.locator(".rf-align-hit").count(),
    0,
    "Single-clicking after drag selection should cleanly dismiss alignment highlight",
  );

  // Switch to Bilingual view -> instant, no 划词翻译, both EN & ZH rendered
  const totalTranslateBeforeSwitch = translateCalls.length;
  await page.locator(".rf-view-switch button", { hasText: "逐段对照" }).click();
  await page.waitForSelector('section.document[data-view="bilingual"]', {
    timeout: 3000,
  });
  assert.equal(
    await page.locator('.reader-dock button[aria-label="划词翻译"]').count(),
    0,
  );
  assert.ok(
    (await page.locator(".rf-paragraph.is-bilingual .rf-orig").count()) >= 1,
  );
  assert.ok(
    (await page.locator(".rf-paragraph.is-bilingual .rf-trans").count()) >= 1,
  );
  await shot(page, "e2e-bilingual-clean.png");

  // Switch back to 原版 PDF -> 划词翻译 returns in dock!
  await page.locator(".rf-view-switch button", { hasText: "原版" }).click();
  await page.waitForSelector('section.document[data-view="pdf"]', {
    timeout: 3000,
  });
  assert.equal(
    await page.locator('.reader-dock button[aria-label="划词翻译"]').count(),
    1,
    "Switching back to original PDF should restore 划词翻译 dock button",
  );

  // Switch back to Split -> INSTANT from cache (0 new translate calls, no progress banner)
  await page.locator('.app-header button[aria-label="全文翻译"]').click();
  await page.waitForSelector('section.document[data-view="split"]', {
    timeout: 2000,
  });
  assert.equal(await page.locator(".fulltext-progress-banner").count(), 0);
  assert.equal(
    translateCalls.length,
    totalTranslateBeforeSwitch,
    "Cached view switches must make 0 translation API calls",
  );

  // Full page reload -> restores Split view straight from local cache with 0 API calls!
  const callsBeforeReload = translateCalls.length;
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(
    'section.document[data-view="split"] .reflow-pane',
    {
      timeout: 15000,
    },
  );
  assert.equal(
    translateCalls.length,
    callsBeforeReload,
    "Reloading an already-translated paper must reuse disk cache with 0 API calls",
  );
  assert.equal(
    await page.locator('.reader-dock button[aria-label="划词翻译"]').count(),
    0,
  );

  /* -------------------------------------------------------------------- */
  /* 6. Cancel Mid-Translation & Resume on Second Untranslated Paper       */
  /* -------------------------------------------------------------------- */
  console.log(
    "6/8 Verifying cancel during translation & clean resume without sticking at 100%...",
  );
  await page.getByRole("button", { name: "文献库" }).click();
  await page.waitForSelector(".paper-row, .rg-node", { timeout: 5000 });
  await page.getByRole("button", { name: "详细表格" }).click();
  // Open second local PDF paper ("Index maintenance in streams" — untranslated)
  await page
    .locator(".paper-row .native-paper-title", {
      hasText: "Index maintenance in streams",
    })
    .click();
  await page.waitForSelector(".pdf-stage .page .textLayer span", {
    timeout: 15000,
  });

  // Start translation, wait for active translation progress, then cancel
  await page.locator('.app-header button[aria-label="全文翻译"]').click();
  await page.waitForSelector(".fulltext-progress-banner", { timeout: 5000 });
  await page.waitForTimeout(260);
  await page
    .locator(".fulltext-progress-banner")
    .getByRole("button", { name: "取消" })
    .click();
  await page.waitForTimeout(250);
  assert.equal(await page.locator(".fulltext-progress-banner").count(), 0);
  assert.equal(
    await page.locator("section.document").getAttribute("data-view"),
    "pdf",
  );

  // Resume translation immediately -> must NOT stick at 100%, completes cleanly into Split view!
  await page.locator('.app-header button[aria-label="全文翻译"]').click();
  await page.waitForSelector(
    'section.document[data-view="split"] .reflow-pane',
    {
      timeout: 20000,
    },
  );
  assert.equal(await page.locator(".assistant-panel").isVisible(), false);

  /* -------------------------------------------------------------------- */
  /* 7. Switch to Another Paper Mid-Translation & Back (Zero Hang!)        */
  /* -------------------------------------------------------------------- */
  console.log(
    "7/8 Verifying switching papers mid-translation continues in background & completes cleanly...",
  );
  // Trigger a fresh full retranslation via Reflow settings popover ("重新翻译全文")
  await page.locator('.rf-topbar button[aria-label="全文翻译设置"]').click();
  await page.getByRole("button", { name: "重新翻译全文" }).click();
  await page.waitForSelector(".fulltext-progress-banner", { timeout: 5000 });

  // While xlj-2 is actively translating, switch to "Reading across columns" via dropdown!
  await page.locator(".paper-switcher .paper-current").click();
  await page
    .locator(".paper-switcher .paper-choice button", {
      hasText: "Reading across columns",
    })
    .first()
    .click();
  await page.waitForSelector(".pdf-stage .page .textLayer span", {
    timeout: 10000,
  });
  await page.waitForTimeout(300);

  // Switch BACK to "Index maintenance in streams" -> must NOT hang, completes cleanly to Split view!
  await page.locator(".paper-switcher .paper-current").click();
  await page
    .locator(".paper-switcher .paper-choice button", {
      hasText: "Index maintenance in streams",
    })
    .first()
    .click();
  await page.waitForSelector(
    'section.document[data-view="split"] .reflow-pane',
    {
      timeout: 20000,
    },
  );
  assert.equal(await page.locator(".fulltext-progress-banner").count(), 0);

  // Dark mode visual check in Split view
  await page.getByRole("button", { name: "切换深色模式" }).click();
  await page.waitForTimeout(200);
  await shot(page, "e2e-split-dark.png");

  /* -------------------------------------------------------------------- */
  /* 8. Paper Switcher Dropdown Stays Open When Closing Multiple Tabs      */
  /* -------------------------------------------------------------------- */
  console.log(
    "8/8 Verifying paper switcher dropdown stays open on clicking × to close multiple tabs...",
  );
  // Open a third paper ("Postings in context") so we have 3 open tabs
  await page.getByRole("button", { name: "文献库" }).click();
  await page.waitForSelector(".paper-row", { timeout: 5000 });
  await page
    .locator(".paper-row .native-paper-title", {
      hasText: "Postings in context",
    })
    .click();
  await page.waitForTimeout(250);

  // Open paper switcher dropdown
  await page.locator(".paper-switcher .paper-current").click();
  await page.waitForSelector('.paper-switcher[data-open="true"]', {
    timeout: 3000,
  });
  const initialTabCount = await page
    .locator(".paper-switcher .paper-choice")
    .count();
  assert.ok(
    initialTabCount >= 3,
    `Expected at least 3 open tabs, got ${initialTabCount}`,
  );

  // Click × on the first tab -> dropdown MUST stay open so user can close more!
  await page
    .locator('.paper-switcher .paper-choice button[title="关闭标签"]')
    .first()
    .click();
  await page.waitForTimeout(120);
  assert.equal(
    await page.locator(".paper-switcher").getAttribute("data-open"),
    "true",
    "Paper switcher dropdown must stay open after clicking × to close a tab",
  );
  assert.equal(
    await page.locator(".paper-switcher .paper-choice").count(),
    initialTabCount - 1,
  );

  // Immediately close a second tab WITHOUT reopening the dropdown!
  await page
    .locator('.paper-switcher .paper-choice button[title="关闭标签"]')
    .first()
    .click();
  await page.waitForTimeout(120);
  assert.equal(
    await page.locator(".paper-switcher").getAttribute("data-open"),
    "true",
    "Paper switcher dropdown must remain open across consecutive × closes",
  );
  assert.equal(
    await page.locator(".paper-switcher .paper-choice").count(),
    initialTabCount - 2,
  );

  // Pressing Escape closes the dropdown cleanly
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator(".paper-switcher").getAttribute("data-open"),
    "false",
  );

  /* -------------------------------------------------------------------- */
  /* 9. Narrow AI Assistant Panel: KaTeX, Tables, Drag-to-Pan, Composer   */
  /* -------------------------------------------------------------------- */
  console.log(
    "9/9 Verifying narrow AI panel formulas, tables, drag-to-pan, icon-only composer, zoom & width toggle...",
  );
  // Switch back to Light mode first and open a paper with Split View + AI Panel.
  await page.getByRole("button", { name: "切换浅色模式" }).click();
  await page.waitForTimeout(120);
  await page.getByRole("button", { name: "文献库" }).click();
  await page.waitForSelector(".paper-row", { timeout: 5000 });
  await page
    .locator(".paper-row .native-paper-title", {
      hasText: "Reading across columns",
    })
    .click();
  await page.waitForSelector(
    'section.document[data-view="split"] .reflow-pane',
    { timeout: 15000 },
  );

  // Seed rich AI answer containing complex display equations, a wide ablation table with KaTeX,
  // and a long inline formula into localStorage for all library papers, then reload & open the AI panel.
  await page.evaluate(async () => {
    const richAnswer = [
      "4) 在假设各节点对独立后，用均值场法迭代求解：",
      "",
      "$$\\Lambda^{p+1}(e_{pq}) = \\frac{1}{Z}\\left(\\rho_1(\\Lambda^p(e_{pq}) - u_1) + \\rho_2(\\Upsilon(v_p, v_q) - u_2)\\right)$$",
      "",
      "其中关键耦合项（式 8）定义为：",
      "",
      "$$\\Upsilon(v_p, v_q) = \\frac{\\sum_s \\Lambda^p(e_{ps})\\Lambda^p(e_{qs})}{\\sqrt{\\sum_s \\Lambda^p(e_{ps})^2}\\sqrt{\\sum_s \\Lambda^p(e_{qs})^2}}$$",
      "",
      "详细消融实验与特征公式对比如下：",
      "",
      "| 方法 | Query | Gallery | 耦合项公式 | mAP | Rank-1 |",
      "| --- | --- | --- | --- | --- | --- |",
      "| Baseline | — | — | $\\Lambda^0(e_{pq}) = Q(e_{pq})$ | 79.88 | 90.12 |",
      "| +NFC | ✓ | ✓ | $\\Lambda^p(e_{pq}) + \\Upsilon(v_p, v_q)$ | 83.92 | 91.83 |",
      "| +IPG | ✓ | ✓ | $\\sum_s \\Lambda^p(e_{ps})\\Lambda^p(e_{qs})$ | 88.02 | 94.77 |",
      "",
      "当模型输出超长行内公式 $\\mathcal{L}_{\\text{total}} = \\lambda_1 \\sum_{p,q} \\Lambda^p(e_{pq}) \\log \\Upsilon(v_p, v_q) + \\lambda_2 \\|\\mathbf{W}\\|_F^2$ 时也应自动支持横向拖动查看 [第 2 页]。",
    ].join("\n");
    const entry = [
      { id: "u-narrow-1", role: "user", content: "解释核心公式和消融表" },
      { id: "a-narrow-1", role: "assistant", content: richAnswer },
    ];
    const ws = await fetch("/api/library/workspace", {
      method: "POST",
      headers: { "X-Reader-Action": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ op: "open", seed: {} }),
    }).then((r) => r.json());
    const catalog = await fetch("/api/library/catalog", {
      headers: { "X-Reader-Action": "1" },
    }).then((r) => (r.ok ? r.json() : { papers: [] }));
    const ids = new Set([
      ...(Array.isArray(ws?.values?.["open-tabs"])
        ? ws.values["open-tabs"]
        : []),
      ...(catalog.papers || []).map((p) => p.id).filter(Boolean),
    ]);
    for (const id of ids) {
      const key = "chat." + id;
      await fetch("/api/library/workspace", {
        method: "POST",
        headers: { "X-Reader-Action": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "save",
          key,
          value: entry,
          epoch: ws.epoch,
          rev: ws.revisions?.[key] || 0,
        }),
      });
    }
    await fetch("/api/library/workspace", {
      method: "POST",
      headers: { "X-Reader-Action": "1", "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "save",
        key: "reader-panel-width",
        value: 284,
        epoch: ws.epoch,
        rev: ws.revisions?.["reader-panel-width"] || 0,
      }),
    });
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(
    'section.document[data-view="split"] .reflow-pane',
    { timeout: 15000 },
  );
  // Open AI panel if docked closed, and ensure 问答 tab is active
  const askDockBtn = page.locator('.reader-dock button[aria-label="阅读助手"]');
  if (await askDockBtn.isVisible()) {
    await askDockBtn.click();
  }
  const askTabBtn = page.locator('.tool-rail button[aria-label="阅读助手"]');
  if (await askTabBtn.isVisible()) {
    await askTabBtn.click();
  }
  await page.waitForSelector(".assistant-panel .md-scroll-shell", {
    timeout: 8000,
  });
  // Ensure panel width is 284px (narrow mode)
  await page.evaluate(() => {
    const panel = document.querySelector(".assistant-panel");
    if (panel instanceof HTMLElement) {
      panel.style.setProperty("--panel-size", "284px");
    }
  });
  await page.waitForTimeout(250);

  // 9a. Verify KaTeX 0.19 CSS/DOM parity (.katex-base present, legacy .base absent)
  // and verify KaTeX sqrt SVG width is NOT clobbered to 15px/18px by global SVG rules.
  const katexParity = await page.evaluate(() => {
    const sqrtSvg = document.querySelector(".assistant-panel .katex .sqrt svg");
    const sqrtStyle = sqrtSvg ? getComputedStyle(sqrtSvg) : null;
    const sqrtBox = sqrtSvg?.getBoundingClientRect();
    return {
      katexBaseCount: document.querySelectorAll(".assistant-panel .katex-base")
        .length,
      legacyBaseCount: document.querySelectorAll(
        ".assistant-panel .katex .base",
      ).length,
      mathShells: document.querySelectorAll(
        '.assistant-panel .md-scroll-shell[data-kind="math"]',
      ).length,
      tableShells: document.querySelectorAll(
        '.assistant-panel .md-scroll-shell[data-kind="table"]',
      ).length,
      sqrtSvgPos: sqrtStyle?.position ?? "",
      sqrtSvgWidth: Math.round(sqrtBox?.width ?? 0),
    };
  });
  assert.ok(
    katexParity.katexBaseCount > 0,
    `Expected katex 0.19 .katex-base elements, got ${JSON.stringify(katexParity)}`,
  );
  assert.equal(
    katexParity.legacyBaseCount,
    0,
    `Legacy katex 0.16 .base elements must not exist: ${JSON.stringify(katexParity)}`,
  );
  assert.equal(
    katexParity.sqrtSvgPos,
    "absolute",
    `KaTeX sqrt SVG must stay position:absolute, got ${JSON.stringify(katexParity)}`,
  );
  assert.ok(
    katexParity.sqrtSvgWidth >= 60,
    `KaTeX sqrt SVG must span its radicand (not clobbered to 15px/18px), got ${JSON.stringify(katexParity)}`,
  );
  assert.equal(katexParity.mathShells, 2, "Expected 2 display math shells");
  assert.equal(katexParity.tableShells, 1, "Expected 1 table shell");

  // Capture clean resting light-mode screenshot before dragging
  await shot(page, "e2e-narrow-chat-light.png");

  // 9b. Display math overflows horizontally without vertical collision AND supports mouse drag-to-pan
  const mathBox = await page.evaluate(() => {
    const shell = document.querySelector(
      '.assistant-panel .md-scroll-shell[data-kind="math"]',
    );
    const track = shell?.querySelector(".md-scroll-track");
    const rect = track?.getBoundingClientRect();
    return {
      pannable: shell?.getAttribute("data-pannable"),
      fadeRight: shell?.getAttribute("data-fade-right"),
      scrollWidth: track?.scrollWidth ?? 0,
      clientWidth: track?.clientWidth ?? 0,
      height: rect?.height ?? 0,
      x: rect ? rect.left + rect.width / 2 : 0,
      y: rect ? rect.top + rect.height / 2 : 0,
    };
  });
  assert.equal(mathBox.pannable, "true", "Wide display math must be pannable");
  assert.equal(
    mathBox.fadeRight,
    "true",
    "Wide display math must show right fade hint",
  );
  assert.ok(
    mathBox.scrollWidth > mathBox.clientWidth + 20,
    `Expected math scrollWidth > clientWidth, got ${JSON.stringify(mathBox)}`,
  );
  assert.ok(
    mathBox.height < 130,
    `Display math height too tall (probable wrapping collision): ${mathBox.height}px`,
  );

  // Drag display math horizontally with mouse pointer
  await page.mouse.move(mathBox.x + 40, mathBox.y);
  await page.mouse.down();
  await page.mouse.move(mathBox.x - 100, mathBox.y, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const mathAfterDrag = await page.evaluate(() => {
    const shell = document.querySelector(
      '.assistant-panel .md-scroll-shell[data-kind="math"]',
    );
    const track = shell?.querySelector(".md-scroll-track");
    return {
      scrollLeft: track?.scrollLeft ?? 0,
      fadeLeft: shell?.getAttribute("data-fade-left"),
    };
  });
  assert.ok(
    mathAfterDrag.scrollLeft > 40,
    `Dragging display math must scroll horizontally, got ${JSON.stringify(mathAfterDrag)}`,
  );
  assert.equal(
    mathAfterDrag.fadeLeft,
    "true",
    "Scrolled display math must show left fade hint",
  );

  // 9c. Table cells stay intact (no shattered +NF/C or 83./92) AND table supports mouse drag-to-pan
  const tableInfo = await page.evaluate(() => {
    const shell = document.querySelector(
      '.assistant-panel .md-scroll-shell[data-kind="table"]',
    );
    const track = shell?.querySelector(".md-scroll-track");
    const rect = track?.getBoundingClientRect();
    const cells = Array.from(shell?.querySelectorAll("td") || []).map((td) => ({
      text: (td.textContent || "").trim(),
      height: Math.round(td.getBoundingClientRect().height),
    }));
    const nfc = cells.find((c) => c.text === "+NFC");
    const metric = cells.find((c) => c.text === "83.92");
    return {
      pannable: shell?.getAttribute("data-pannable"),
      scrollWidth: track?.scrollWidth ?? 0,
      clientWidth: track?.clientWidth ?? 0,
      nfcHeight: nfc?.height ?? 999,
      metricHeight: metric?.height ?? 999,
      x: rect ? rect.left + rect.width / 2 : 0,
      y: rect ? rect.top + rect.height / 2 : 0,
    };
  });
  assert.equal(tableInfo.pannable, "true", "Wide table must be pannable");
  assert.ok(
    tableInfo.scrollWidth > tableInfo.clientWidth + 20,
    `Expected table scrollWidth > clientWidth, got ${JSON.stringify(tableInfo)}`,
  );
  assert.ok(
    tableInfo.nfcHeight <= 44 && tableInfo.metricHeight <= 44,
    `Short table cells must stay single-line intact, got ${JSON.stringify(tableInfo)}`,
  );

  // Drag table horizontally with mouse pointer
  await page.mouse.move(tableInfo.x + 40, tableInfo.y);
  await page.mouse.down();
  await page.mouse.move(tableInfo.x - 110, tableInfo.y, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const tableScrollLeft = await page.evaluate(() => {
    const track = document.querySelector(
      '.assistant-panel .md-scroll-shell[data-kind="table"] .md-scroll-track',
    );
    return track?.scrollLeft ?? 0;
  });
  assert.ok(
    tableScrollLeft > 40,
    `Dragging table must scroll horizontally, got scrollLeft=${tableScrollLeft}`,
  );

  // 9d. Narrow composer buttons: icon-only, labels hidden, single clean horizontal row
  const composerNarrow = await page.evaluate(() => {
    const panelWidth = Math.round(
      document.querySelector(".assistant-panel")?.getBoundingClientRect()
        .width ?? 0,
    );
    const selectors = [
      ".composer .add-excerpt",
      ".composer .annotate-toggle",
      ".composer .web-search-toggle",
      ".composer .send",
    ];
    const buttons = selectors.map((sel) => {
      const btn = document.querySelector(sel);
      const r = btn?.getBoundingClientRect();
      const span = btn?.querySelector("span");
      return {
        sel,
        exists: !!btn,
        left: r?.left ?? 0,
        right: r?.right ?? 0,
        cy: r ? r.top + r.height / 2 : 0,
        width: r?.width ?? 0,
        labelDisplay: span ? getComputedStyle(span).display : "n/a",
      };
    });
    return { panelWidth, buttons };
  });
  assert.ok(
    composerNarrow.panelWidth <= 295,
    `Expected narrow panel <= 295px, got ${composerNarrow.panelWidth}px`,
  );
  for (const b of composerNarrow.buttons) {
    assert.ok(b.exists, `Missing composer button ${b.sel}`);
    assert.ok(
      Math.abs(b.cy - composerNarrow.buttons[0].cy) <= 3,
      `Composer buttons must sit on a single row: ${JSON.stringify(composerNarrow.buttons)}`,
    );
  }
  for (const b of composerNarrow.buttons.slice(0, 3)) {
    assert.equal(
      b.labelDisplay,
      "none",
      `Narrow composer button label must be hidden for ${b.sel}, got ${b.labelDisplay}`,
    );
  }
  for (let i = 0; i < composerNarrow.buttons.length - 1; i++) {
    assert.ok(
      composerNarrow.buttons[i].right <= composerNarrow.buttons[i + 1].left + 1,
      `Composer buttons must not overlap: ${JSON.stringify(composerNarrow.buttons)}`,
    );
  }

  // Toggle annotate & web search buttons in icon-only mode
  await page.locator(".composer .annotate-toggle").click();
  assert.equal(
    await page
      .locator(".composer .annotate-toggle")
      .getAttribute("aria-pressed"),
    "true",
  );
  await page.locator(".composer .web-search-toggle").click();
  assert.equal(
    await page
      .locator(".composer .web-search-toggle")
      .getAttribute("aria-pressed"),
    "true",
  );

  // Hover math shell first so floating Copy/Zoom toolbar becomes visible & clickable
  const firstMathShell = page
    .locator('.assistant-panel .md-scroll-shell[data-kind="math"]')
    .first();
  await firstMathShell.hover();
  await firstMathShell.locator(".md-zoom-btn").click();
  await page.waitForSelector('.md-zoom-dialog[data-kind="math"]', {
    timeout: 3000,
  });
  assert.ok(
    (await page
      .locator('.md-zoom-dialog[data-kind="math"] .katex-display')
      .count()) >= 1,
  );
  await shot(page, "e2e-narrow-chat-zoom.png");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  assert.equal(await page.locator(".md-zoom-dialog").count(), 0);

  const firstTableShell = page
    .locator('.assistant-panel .md-scroll-shell[data-kind="table"]')
    .first();
  await firstTableShell.hover();
  await firstTableShell.locator(".md-zoom-btn").click();
  await page.waitForSelector('.md-zoom-dialog[data-kind="table"] table', {
    timeout: 3000,
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(100);
  assert.equal(await page.locator(".md-zoom-dialog").count(), 0);

  // Dark mode screenshot of narrow AI panel
  await page.getByRole("button", { name: "切换深色模式" }).click();
  await page.waitForTimeout(180);
  await shot(page, "e2e-narrow-chat-dark.png");
  await page.getByRole("button", { name: "切换浅色模式" }).click();
  await page.waitForTimeout(120);

  // 9f. Panel width expand/restore toggle widens sidebar & restores text labels cleanly
  await page.locator(".assistant-panel .panel-width-toggle").click();
  await page.waitForTimeout(180);
  const expandedState = await page.evaluate(() => ({
    width: Math.round(
      document.querySelector(".assistant-panel")?.getBoundingClientRect()
        .width ?? 0,
    ),
    pressed: document
      .querySelector(".assistant-panel .panel-width-toggle")
      ?.getAttribute("aria-pressed"),
    labelDisplay: getComputedStyle(
      document.querySelector(".composer .annotate-toggle span"),
    ).display,
  }));
  assert.ok(
    expandedState.width >= 440,
    `Panel width toggle must widen panel >= 440px, got ${JSON.stringify(expandedState)}`,
  );
  assert.equal(expandedState.pressed, "true");
  assert.notEqual(
    expandedState.labelDisplay,
    "none",
    "Expanded panel should display button labels again",
  );

  await page.locator(".assistant-panel .panel-width-toggle").click();
  await page.waitForTimeout(180);
  const restoredWidth = await page.evaluate(() =>
    Math.round(
      document.querySelector(".assistant-panel")?.getBoundingClientRect()
        .width ?? 0,
    ),
  );
  assert.ok(
    restoredWidth <= 295,
    `Second click on width toggle must restore narrow width <= 295px, got ${restoredWidth}px`,
  );

  /* -------------------------------------------------------------------- */
  /* 10. Original PDF & Translated Markdown Hyperlinks + Jump History      */
  /* -------------------------------------------------------------------- */
  console.log(
    "10/10 Verifying PDF internal/external hyperlinks, drag-select safety, Markdown cross-refs & jump-back...",
  );
  const linkPdfPath = path.join(
    os.tmpdir(),
    `folio-hyperlinks-e2e-${process.pid}.pdf`,
  );
  try {
    const pyGen = `
import sys
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas
c = Canvas(sys.argv[1], pagesize=(600, 780), invariant=1)
def span_rect(x, y, line, sub, font="Times-Roman", size=12):
    idx = line.index(sub)
    x0 = x + stringWidth(line[:idx], font, size)
    x1 = x0 + stringWidth(sub, font, size)
    return (x0, y - 3, x1, y + size)
c.setTitle("Hyperlink Navigation Benchmark")
c.setFont("Times-Bold", 20)
c.drawString(48, 720, "Hyperlink Navigation Benchmark")
c.setFont("Times-Bold", 14)
c.drawString(48, 678, "1 Introduction")
c.setFont("Times-Roman", 12)
l1 = "Our official code repository is public for reproducibility."
c.drawString(48, 646, l1)
c.linkURL("https://example.org/folio-code", span_rect(48, 646, l1, "official code repository"), relative=0)
l2 = "See Section 2 for the architecture and [1] for baseline metrics."
c.drawString(48, 616, l2)
c.linkRect("", "sec2", span_rect(48, 616, l2, "Section 2"), relative=0)
c.linkRect("", "ref1", span_rect(48, 616, l2, "[1]"), relative=0)
l3 = "We provide the detailed proof and arXiv:2601.01685v2 reference."
c.drawString(48, 586, l3)
c.linkRect("", "appA", span_rect(48, 586, l3, "detailed proof"), relative=0)
c.drawString(48, 556, "Key trends appear in Figure 1 and Table 1 across benchmarks.")
c.showPage()

c.bookmarkPage("sec2")
c.setFont("Times-Bold", 14)
c.drawString(48, 720, "2 Method")
c.setFont("Times-Roman", 12)
c.drawString(48, 686, "Previous systems [1, 2] compare latency in Table 1 and Figure 1.")
c.drawString(48, 636, "Figure 1. Architecture overview of our hyperlink indexing system.")
c.drawString(48, 586, "Table 1. Latency benchmark across academic papers.")
for idx in range(6):
    y_pos = 526 - idx * 72
    c.drawString(48, y_pos, f"Experimental paragraph {idx + 1}: continuous scrolling and proportional viewport synchronization keep both columns aligned across multi-page scholarly articles.")
    c.drawString(48, y_pos - 18, f"Additional evaluation details for trial {idx + 1} confirm consistent latency under realistic citation graphs and dense cross-reference workloads.")
c.showPage()

c.bookmarkPage("appA")
c.setFont("Times-Bold", 14)
c.drawString(48, 720, "Appendix A Proofs")
c.setFont("Times-Roman", 12)
c.drawString(48, 686, "Full mathematical derivation is presented in this appendix.")
c.setFont("Times-Bold", 14)
c.drawString(48, 626, "References")
c.bookmarkPage("ref1")
c.setFont("Times-Roman", 11)
c.drawString(48, 594, "[1] Alice Smith. Fast Hyperlink Indexing. SIGIR 2025. https://example.org/sigir25")
c.drawString(48, 566, "[2] Bob Jones. Reading Flow in Dual-Column PDFs. CHI 2026. doi:10.1145/999999")
c.save()
`;
    execFileSync(
      "uv",
      [
        "run",
        "--python",
        "3.12",
        "--with",
        "reportlab",
        "python",
        "-c",
        pyGen,
        linkPdfPath,
      ],
      { stdio: "pipe" },
    );

    const importResp = await fetch(
      `${BASE_URL}/api/library/skill/papers/import-local`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Reader-Action": "1",
        },
        body: JSON.stringify({
          path: linkPdfPath,
          title: "Hyperlink Navigation Benchmark",
          folder: "Reading Notes",
        }),
      },
    );
    assert.equal(
      importResp.ok,
      true,
      "Importing hyperlink test PDF must succeed",
    );
    const imported = await importResp.json();
    const linkPaperId = imported.paper.id;

    // Reload app on the imported hyperlink paper and capture external window.open calls
    await page.goto(`${BASE_URL}/#read/${linkPaperId}`);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(
      '.pdf-stage .page[data-page-number="1"] .pdf-link-layer .pdf-link-hit',
      { timeout: 15000 },
    );
    await page.evaluate(() => {
      window.__openedUrls = [];
      window.open = (url, target, features) => {
        window.__openedUrls.push({ url, target, features });
        return null;
      };
    });

    const pdfLinksSummary = await page.evaluate(() => {
      const hits = [
        ...document.querySelectorAll(
          '.pdf-stage .page[data-page-number="1"] .pdf-link-hit',
        ),
      ];
      return hits.map((el) => ({
        cls: el.className,
        href: el.getAttribute("href"),
        destPage: el.getAttribute("data-dest-page"),
        w: Math.round(el.getBoundingClientRect().width),
        h: Math.round(el.getBoundingClientRect().height),
      }));
    });
    assert.ok(
      pdfLinksSummary.some(
        (l) =>
          l.cls.includes("is-external") &&
          l.href === "https://example.org/folio-code" &&
          l.w > 20 &&
          l.h > 5,
      ),
      `Expected external PDF link hit on page 1, got ${JSON.stringify(pdfLinksSummary)}`,
    );
    assert.ok(
      pdfLinksSummary.some(
        (l) => l.cls.includes("is-internal") && l.destPage === "2",
      ),
      `Expected internal PDF link targeting page 2, got ${JSON.stringify(pdfLinksSummary)}`,
    );
    assert.ok(
      pdfLinksSummary.some(
        (l) => l.cls.includes("is-internal") && l.destPage === "3",
      ),
      `Expected internal PDF link targeting page 3, got ${JSON.stringify(pdfLinksSummary)}`,
    );

    // 10a. Drag-selecting text starting right on top of an internal PDF link must select text, NOT jump!
    const sec2Hit = page
      .locator(
        '.pdf-stage .page[data-page-number="1"] .pdf-link-hit.is-internal[data-dest-page="2"]',
      )
      .first();
    const sec2Box = await sec2Hit.boundingBox();
    assert.ok(sec2Box, "Internal link bounding box must exist");
    await page.mouse.move(sec2Box.x + 4, sec2Box.y + sec2Box.height / 2);
    await page.mouse.down();
    await page.mouse.move(sec2Box.x + 150, sec2Box.y + sec2Box.height / 2, {
      steps: 10,
    });
    await page.mouse.up();
    await page.waitForTimeout(160);
    const afterDrag = await page.evaluate(() => ({
      selected: window.getSelection()?.toString().trim() || "",
      pageInput:
        document.querySelector(".doc-tools .page-jump input")?.value || "",
      backCount: document.querySelectorAll(".jump-history-btn").length,
    }));
    assert.ok(
      afterDrag.selected.length >= 4,
      `Dragging from PDF link must still select text cleanly, got ${JSON.stringify(afterDrag)}`,
    );
    assert.equal(
      afterDrag.pageInput,
      "1",
      "Dragging across an internal PDF link must NOT trigger a jump",
    );
    assert.equal(afterDrag.backCount, 0);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);

    // 10b. Clicking external PDF link calls openExternalUrl -> window.open
    await page
      .locator(
        '.pdf-stage .page[data-page-number="1"] .pdf-link-hit.is-external',
      )
      .first()
      .click();
    await page.waitForTimeout(80);
    const openedAfterPdfExt = await page.evaluate(() => window.__openedUrls);
    assert.equal(openedAfterPdfExt.length, 1);
    assert.equal(openedAfterPdfExt[0].url, "https://example.org/folio-code");

    // 10c. Clicking internal PDF link jumps to page 2 & shows jump-back button
    await sec2Hit.click();
    await page.waitForSelector(".jump-history-nav .jump-history-btn", {
      timeout: 4000,
    });
    await page.waitForTimeout(250);
    assert.equal(
      await page.locator(".doc-tools .page-jump input").inputValue(),
      "2",
      "Clicking internal PDF link targeting page 2 must navigate to page 2",
    );
    assert.ok(
      (await page.locator(".jump-history-btn").first().innerText()).includes(
        "返回第 1 页",
      ),
      "Jump-back button should show '返回第 1 页'",
    );

    // Click jump-back button -> returns to page 1 & shows Forward button
    await page.locator(".jump-history-btn").first().click();
    await page.waitForTimeout(260);
    assert.equal(
      await page.locator(".doc-tools .page-jump input").inputValue(),
      "1",
      "Clicking jump-back button must return to page 1",
    );
    assert.equal(
      await page
        .locator('.jump-history-btn[aria-label="前进到下一处"]')
        .count(),
      1,
      "Forward jump button should appear after jumping back",
    );

    // Keyboard shortcuts: Alt+ArrowRight jumps forward to page 2, Alt+ArrowLeft returns to page 1
    await page.keyboard.press("Alt+ArrowRight");
    await page.waitForTimeout(240);
    assert.equal(
      await page.locator(".doc-tools .page-jump input").inputValue(),
      "2",
      "Alt+ArrowRight shortcut should jump forward to page 2",
    );
    await page.keyboard.press("Alt+ArrowLeft");
    await page.waitForTimeout(240);
    assert.equal(
      await page.locator(".doc-tools .page-jump input").inputValue(),
      "1",
      "Alt+ArrowLeft shortcut should jump back to page 1",
    );

    // 10d. Full-text translation -> verify Markdown external links, internal PDF anchors & cross-references!
    await page.locator('.app-header button[aria-label="全文翻译"]').click();
    await page.waitForSelector(
      'section.document[data-view="split"] .reflow-pane .rf-article',
      { timeout: 25000 },
    );
    await page.waitForTimeout(300);

    // Close assistant panel if open so Split view has generous room for screenshots
    if (await page.locator(".assistant-panel").isVisible()) {
      await page
        .locator('.assistant-panel button[aria-label="收起助手"]')
        .click();
      await page.waitForTimeout(150);
    }

    const mdLinksState = await page.evaluate(() => {
      const extLinks = [
        ...document.querySelectorAll(".reflow-pane a.rf-link.is-external"),
      ].map((a) => ({ href: a.getAttribute("href"), text: a.textContent }));
      const intLinks = [
        ...document.querySelectorAll(".reflow-pane a.rf-link.is-internal"),
      ].map((a) => ({
        href: a.getAttribute("href"),
        page: a.getAttribute("data-jump-page"),
        text: a.textContent,
      }));
      const citeLinks = [
        ...document.querySelectorAll(".reflow-pane button.rf-cite-link"),
      ].map((b) => ({
        text: b.textContent,
        page: b.getAttribute("data-jump-page"),
      }));
      return { extLinks, intLinks, citeLinks };
    });

    assert.ok(
      mdLinksState.extLinks.some(
        (l) => l.href === "https://example.org/folio-code",
      ),
      `Expected extracted PDF external link in Markdown, got ${JSON.stringify(mdLinksState.extLinks)}`,
    );
    assert.ok(
      mdLinksState.extLinks.some(
        (l) => l.href === "https://arxiv.org/abs/2601.01685v2",
      ),
      `Expected auto-linked arXiv URL in Markdown, got ${JSON.stringify(mdLinksState.extLinks)}`,
    );
    assert.ok(
      mdLinksState.intLinks.some(
        (l) => l.page === "3" && l.href?.startsWith("#folio-dest-p3"),
      ),
      `Expected non-standard internal PDF link ('detailed proof') preserved in Markdown, got ${JSON.stringify(mdLinksState.intLinks)}`,
    );
    assert.ok(
      mdLinksState.citeLinks.some((c) => c.text === "1" && c.page === "3"),
      `Expected clickable citation [1] targeting page 3, got ${JSON.stringify(mdLinksState.citeLinks)}`,
    );
    assert.ok(
      mdLinksState.citeLinks.some(
        (c) => /Section 2/i.test(c.text || "") && c.page === "2",
      ),
      `Expected clickable Section 2 cross-ref targeting page 2, got ${JSON.stringify(mdLinksState.citeLinks)}`,
    );
    assert.ok(
      mdLinksState.citeLinks.some(
        (c) => /Figure 1/i.test(c.text || "") && c.page === "2",
      ),
      `Expected clickable Figure 1 cross-ref targeting page 2, got ${JSON.stringify(mdLinksState.citeLinks)}`,
    );
    assert.ok(
      mdLinksState.citeLinks.some(
        (c) => /Table 1/i.test(c.text || "") && c.page === "2",
      ),
      `Expected clickable Table 1 cross-ref targeting page 2, got ${JSON.stringify(mdLinksState.citeLinks)}`,
    );

    // Click external Markdown link -> calls window.open cleanly
    await page
      .locator(
        '.reflow-pane a.rf-link.is-external[href="https://example.org/folio-code"]',
      )
      .first()
      .click();
    await page.waitForTimeout(80);
    const openedAfterMdExt = await page.evaluate(() => window.__openedUrls);
    assert.equal(openedAfterMdExt.length, 2);
    assert.equal(openedAfterMdExt[1].url, "https://example.org/folio-code");

    // Click citation [1] in Markdown -> scrolls down to References on page 3, syncs PDF, shows rf-jump-nav!
    const topBeforeCite = await page.evaluate(
      () => document.querySelector(".reflow-pane .rf-scroll")?.scrollTop ?? 0,
    );
    await page
      .locator('.reflow-pane button.rf-cite-link[data-jump-page="3"]', {
        hasText: /^1$/,
      })
      .first()
      .click();
    await page.waitForSelector(".reflow-pane .rf-jump-nav .rf-jump-btn", {
      timeout: 4000,
    });
    await page.waitForTimeout(450);
    const afterCiteJump = await page.evaluate(() => ({
      scrollTop:
        document.querySelector(".reflow-pane .rf-scroll")?.scrollTop ?? 0,
      pdfPage:
        document.querySelector(".doc-tools .page-jump input")?.value || "",
      backText:
        document.querySelector(".reflow-pane .rf-jump-btn")?.textContent || "",
    }));
    assert.ok(
      afterCiteJump.scrollTop > topBeforeCite + 40,
      `Clicking [1] citation must scroll Markdown down to reference on page 3: before=${topBeforeCite}, after=${JSON.stringify(afterCiteJump)}`,
    );
    assert.equal(
      afterCiteJump.pdfPage,
      "3",
      "Clicking [1] citation in Split view should sync left PDF to page 3",
    );
    assert.ok(afterCiteJump.backText.includes("返回第 1 页"));

    // Screenshot Light & Dark Split view with Markdown links & jump-back button visible!
    await shot(page, "e2e-hyperlinks-split-light.png");
    await page.getByRole("button", { name: "切换深色模式" }).click();
    await page.waitForTimeout(180);
    await shot(page, "e2e-hyperlinks-split-dark.png");
    await page.getByRole("button", { name: "切换浅色模式" }).click();
    await page.waitForTimeout(120);

    // Click rf-jump-btn -> returns both Markdown scrollTop and left PDF cleanly to page 1!
    await page.locator(".reflow-pane .rf-jump-btn").first().click();
    await page.waitForTimeout(450);
    const afterMdBack = await page.evaluate(() => ({
      scrollTop:
        document.querySelector(".reflow-pane .rf-scroll")?.scrollTop ?? 0,
      pdfPage:
        document.querySelector(".doc-tools .page-jump input")?.value || "",
    }));
    assert.ok(
      Math.abs(afterMdBack.scrollTop - topBeforeCite) <= 40,
      `Jumping back in Markdown must restore scrollTop (~${topBeforeCite}), got ${JSON.stringify(afterMdBack)}`,
    );
    assert.equal(afterMdBack.pdfPage, "1");

    // Click non-standard internal Markdown link ('detailed proof' -> #folio-dest-p3) -> jumps to page 3!
    await page
      .locator('.reflow-pane a.rf-link.is-internal[data-jump-page="3"]')
      .first()
      .click();
    await page.waitForTimeout(450);
    assert.equal(
      await page.locator(".doc-tools .page-jump input").inputValue(),
      "3",
      "Clicking preserved non-standard internal link in Markdown must jump to page 3",
    );
  } finally {
    try {
      fs.unlinkSync(linkPdfPath);
    } catch {}
  }

  assert.deepEqual(
    pageErrors,
    [],
    `Unexpected page errors: ${pageErrors.join("; ")}`,
  );
  console.log(
    "ALL 10 REAL-BROWSER E2E SUITES PASSED (0 page errors, 0px jitter)!",
  );
  await browser.close();
} finally {
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {}
}
