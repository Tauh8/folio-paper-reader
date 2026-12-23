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
import { spawn } from "node:child_process";
import fs from "node:fs";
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

  assert.deepEqual(
    pageErrors,
    [],
    `Unexpected page errors: ${pageErrors.join("; ")}`,
  );
  console.log(
    "ALL 8 REAL-BROWSER E2E SUITES PASSED (0 page errors, 0px jitter)!",
  );
  await browser.close();
} finally {
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {}
}
