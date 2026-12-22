import assert from "node:assert/strict";
import test from "node:test";
import {
  renderKatexHtml,
  splitTokensWithHighlight,
  tokenizeInlineRich,
} from "../app/desk/inlineRich.ts";
import {
  buildScrollKnots,
  pdfPosToReflowTop,
  reflowTopToPdfPos,
} from "../app/desk/scrollSync.ts";
import {
  MAX_FORMULA_ROUNDS,
  normalizeFormulaLatex,
  reconstructFormulaWithCheck,
  validateFormulaLatex,
} from "../app/desk/formulaLatex.ts";
import { splitTranslatedSentences } from "../app/desk/sentenceAlign.ts";

test("inlineRich preserves inline KaTeX and \\(...\\) when highlighting a sentence", () => {
  const text =
    "其中 $y_i$ 是原始图像 $x_i$ 的类别标签，\\(\\theta_{ik}\\) 是第 $k$ 个类中心与特征之间的夹角。训练期间以 $\\xi=0.2$ 概率应用 RSP。";
  const sentences = splitTranslatedSentences(text);
  assert.equal(
    sentences.length,
    2,
    "decimal 0.2 inside math must not split sentence",
  );

  const first = sentences[0];
  const split = splitTokensWithHighlight(text, [first.start, first.end]);
  assert.equal(split.before.length, 0);
  const mathHits = split.hit.filter((t) => t.kind === "inline-math");
  assert.equal(mathHits.length, 4);
  assert.deepEqual(
    mathHits.map((m) => m.value),
    ["y_i", "x_i", "\\theta_{ik}", "k"],
  );
  // Every highlighted math token renders to valid KaTeX HTML (never raw $...$!)
  for (const m of mathHits) {
    const html = renderKatexHtml(m.value, false);
    assert.ok(
      html.includes('class="katex"'),
      `expected KaTeX HTML for ${m.value}`,
    );
  }
  // Remainder also preserves $\xi=0.2$ as inline-math
  assert.ok(
    split.after.some((t) => t.kind === "inline-math" && t.value === "\\xi=0.2"),
  );
});

test("inlineRich snaps highlight boundaries outward instead of tearing a math span in half", () => {
  const text = "Loss $\\mathcal{L}_{arc}(x_i, y_i)$ improves robustness.";
  // Slice right into the middle of $\mathcal{L}_{arc}(x_i, y_i)$
  const startInside = text.indexOf("arc");
  const endInside = text.indexOf("y_i") + 2;
  const split = splitTokensWithHighlight(text, [startInside, endInside]);
  assert.equal(split.hit.length, 1);
  assert.equal(split.hit[0].kind, "inline-math");
  assert.equal(split.hit[0].value, "\\mathcal{L}_{arc}(x_i, y_i)");
});

test("inlineRich handles display math, bold, code, and bare subscript notation", () => {
  const tokens = tokenizeInlineRich(
    "Use **TopoFR** with `k=5` and \\[a \\ge 0\\] plus x_{i}.",
  );
  assert.ok(tokens.some((t) => t.kind === "bold" && t.value === "TopoFR"));
  assert.ok(tokens.some((t) => t.kind === "code" && t.value === "k=5"));
  assert.ok(
    tokens.some((t) => t.kind === "display-math" && t.value === "a \\ge 0"),
  );
  assert.ok(
    tokens.some((t) => t.kind === "inline-math" && t.value === "x_{i}"),
  );
});

test("scrollSync maps continuous PDF positions smoothly without page-jumping", () => {
  const knots = buildScrollKnots(
    [
      { page: 1, y: 0 },
      { page: 2, y: 900 },
      { page: 3, y: 2400 },
      { page: 4, y: 3100 },
    ],
    4.6,
    3800,
  );

  // Every small PDF scroll increment produces a smooth monotonic scrollTop increase
  const samples = [1.0, 1.1, 1.25, 1.5, 1.9, 2.0, 2.3, 2.7, 3.0, 3.5, 4.0, 4.6];
  const tops = samples.map((p) => pdfPosToReflowTop(knots, p));
  assert.equal(tops[0], 0);
  assert.equal(tops[tops.length - 1], 3800);
  for (let i = 1; i < tops.length; i++) {
    assert.ok(
      tops[i] > tops[i - 1],
      `expected strictly monotonic increase at sample ${samples[i]}: ${tops[i - 1]} -> ${tops[i]}`,
    );
  }
  // Exact anchor alignment on page boundaries
  assert.equal(pdfPosToReflowTop(knots, 2.0), 900);
  assert.equal(pdfPosToReflowTop(knots, 2.5), 1650);
  assert.equal(pdfPosToReflowTop(knots, 3.0), 2400);

  // Round-trip inverse mapping from right Markdown scroll back to left PDF
  const inv = reflowTopToPdfPos(knots, 1650);
  assert.equal(inv.page, 2);
  assert.ok(Math.abs(inv.fraction - 0.5) < 1e-6);
});

test("formulaLatex validates KaTeX compilation, symbol recall, and equation tag", () => {
  const raw = "N+(a|0, Σ) = 2N(a|0, Σ), a >= 0. 0, a < 0.";
  const good =
    "\\mathcal{N}^+(a \\mid 0, \\Sigma) = \\begin{cases} 2\\mathcal{N}(a \\mid 0, \\Sigma), & a \\ge 0. \\\\ 0, & a < 0. \\end{cases} \\tag{4}";
  const vGood = validateFormulaLatex(good, raw, "(4)");
  assert.equal(
    vGood.ok,
    true,
    `unexpected errors: ${vGood.reasons.join("; ")}`,
  );

  // Broken brace must fail KaTeX compilation
  const broken = "\\mathcal{N}^+(a|0, \\Sigma = \\frac{1}{2";
  const vBroken = validateFormulaLatex(broken, raw, "(4)");
  assert.equal(vBroken.ok, false);
  assert.ok(vBroken.reasons.some((r) => r.includes("KaTeX")));

  // Wrong tag must fail
  const wrongTag =
    "\\mathcal{N}^+(a|0, \\Sigma) = 2\\mathcal{N}(a|0, \\Sigma) \\tag{9}";
  const vWrongTag = validateFormulaLatex(wrongTag, raw, "(4)");
  assert.equal(vWrongTag.ok, false);
  assert.ok(vWrongTag.reasons.some((r) => r.includes("公式编号")));

  // normalizeFormulaLatex cleans fences & adds \tag when missing
  const norm = normalizeFormulaLatex("$$\na = b + c\n$$", "(12)");
  assert.equal(norm, "a = b + c \\tag{12}");
});

test("reconstructFormulaWithCheck retries with error feedback up to 3 rounds and falls back to image on 3rd failure", async () => {
  const rawText =
    "h_phi(x_i) = (1 - pi) U(0, Omega) / (pi N+(E(g_i)|0, Sigma) + (1 - pi) U(0, Omega))";
  const ac = new AbortController();

  // Case 1: Round 1 has KaTeX syntax error, Round 2 fixes it and passes!
  const seenFeedback = [];
  let calls = 0;
  const resOk = await reconstructFormulaWithCheck(
    { rawText, equationTag: "(5)" },
    async (req) => {
      calls++;
      if (req.errorFeedback) seenFeedback.push(req.errorFeedback);
      if (req.round === 1) {
        return {
          latex:
            "h_\\varphi(\\tilde{x}_i) = \\frac{(1-\\pi)\\mathcal{U}(0,\\Omega)}{\\pi\\mathcal{N}^+(E(\\tilde{g}_i)|0,\\Sigma",
          confidence: "medium",
        };
      }
      return {
        latex:
          "h_\\varphi(\\tilde{x}_i) = \\frac{(1-\\pi)\\mathcal{U}(0,\\Omega)}{\\pi\\mathcal{N}^+(E(\\tilde{g}_i)|0,\\Sigma) + (1-\\pi)\\mathcal{U}(0,\\Omega)} \\tag{5}",
        confidence: "high",
      };
    },
    ac.signal,
  );
  assert.equal(resOk.ok, true);
  assert.equal(resOk.rounds, 2);
  assert.equal(calls, 2);
  assert.equal(seenFeedback.length, 1);
  assert.ok(seenFeedback[0].includes("KaTeX"));

  // Case 2: All 3 rounds fail -> returns ok: false so caller falls back to cropped image
  let failCalls = 0;
  const resFail = await reconstructFormulaWithCheck(
    { rawText, equationTag: "(5)" },
    async () => {
      failCalls++;
      return { latex: "\\invalidcommand{unclosed", confidence: "low" };
    },
    ac.signal,
  );
  assert.equal(resFail.ok, false);
  assert.equal(resFail.rounds, MAX_FORMULA_ROUNDS);
  assert.equal(failCalls, 3);
});
