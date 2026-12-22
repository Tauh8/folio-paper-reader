import katex from "katex";

export const MAX_FORMULA_ROUNDS = 3;

export type FormulaValidation = {
  ok: boolean;
  latex: string;
  reasons: string[];
  recall: number;
};

export type FormulaAttemptRequest = {
  rawText: string;
  equationTag?: string;
  contextBefore?: string;
  contextAfter?: string;
  imageDataUrl?: string;
  round: number;
  previousAttempt?: string;
  errorFeedback?: string;
};

export type FormulaAttemptResponse = {
  latex: string;
  confidence?: "high" | "medium" | "low";
  notes?: string;
};

export type FormulaRequester = (
  req: FormulaAttemptRequest,
  signal: AbortSignal,
) => Promise<FormulaAttemptResponse | null>;

// Map Unicode math/Greek glyphs commonly extracted from PDFs to canonical ASCII/LaTeX token keys.
const GREEK_AND_SYMBOL_MAP: Record<string, string> = {
  α: "alpha",
  β: "beta",
  γ: "gamma",
  δ: "delta",
  ε: "epsilon",
  ϵ: "epsilon",
  ζ: "zeta",
  η: "eta",
  θ: "theta",
  ϑ: "theta",
  ι: "iota",
  κ: "kappa",
  λ: "lambda",
  μ: "mu",
  ν: "nu",
  ξ: "xi",
  π: "pi",
  ρ: "rho",
  σ: "sigma",
  τ: "tau",
  υ: "upsilon",
  φ: "phi",
  ϕ: "phi",
  χ: "chi",
  ψ: "psi",
  ω: "omega",
  Γ: "Gamma",
  Δ: "Delta",
  Θ: "Theta",
  Λ: "Lambda",
  Ξ: "Xi",
  Π: "Pi",
  Σ: "Sigma",
  Υ: "Upsilon",
  Φ: "Phi",
  Ψ: "Psi",
  Ω: "Omega",
  "∑": "sum",
  "∏": "prod",
  "∫": "int",
  "∞": "infty",
  "≤": "le",
  "≥": "ge",
  "≠": "neq",
  "≈": "approx",
  "∈": "in",
  "∉": "notin",
  "⊂": "subset",
  "⊆": "subseteq",
  "∪": "cup",
  "∩": "cap",
  "∀": "forall",
  "∃": "exists",
  "∂": "partial",
  "∇": "nabla",
  "×": "times",
  "·": "cdot",
  "±": "pm",
  "→": "to",
  "⇒": "Rightarrow",
  "↔": "leftrightarrow",
};

const LATEX_SYNONYMS: Record<string, string> = {
  varepsilon: "epsilon",
  varphi: "phi",
  vartheta: "theta",
  varrho: "rho",
  leq: "le",
  leqslant: "le",
  geq: "ge",
  geqslant: "ge",
  ne: "neq",
  rightarrow: "to",
  longrightarrow: "to",
  leftarrow: "gets",
  sum: "sum",
  prod: "prod",
  int: "int",
  iint: "int",
  iiint: "int",
};

const LATEX_FORMATTING_CMDS = new Set([
  "text",
  "mathrm",
  "mathbf",
  "mathcal",
  "mathbb",
  "mathfrak",
  "mathit",
  "mathsf",
  "mathtt",
  "boldsymbol",
  "bm",
  "operatorname",
  "left",
  "right",
  "big",
  "Big",
  "bigg",
  "Bigg",
  "bigl",
  "bigr",
  "Bigl",
  "Bigr",
  "displaystyle",
  "textstyle",
  "scriptstyle",
  "quad",
  "qquad",
  "hspace",
  "vspace",
  "phantom",
  "begin",
  "end",
  "aligned",
  "align",
  "cases",
  "matrix",
  "pmatrix",
  "bmatrix",
  "vmatrix",
  "array",
  "split",
  "gathered",
  "frac",
  "dfrac",
  "tfrac",
  "sqrt",
  "hat",
  "widehat",
  "tilde",
  "widetilde",
  "bar",
  "overline",
  "underline",
  "vec",
  "dot",
  "ddot",
  "tag",
  "label",
  "limits",
  "nolimits",
  "substack",
  "stackrel",
  "overset",
  "underset",
  "color",
  "textcolor",
  "boxed",
  "not",
  "rm",
  "bf",
  "it",
  "cal",
  "scr",
  "cr",
  "hline",
]);

function normalizeTagDigits(tag?: string): string {
  if (!tag) return "";
  return tag
    .trim()
    .replace(/^\(\s*/, "")
    .replace(/\s*\)$/, "")
    .trim();
}

/**
 * Strip code fences / surrounding math delimiters and attach `\tag{N}` cleanly if needed.
 */
export function normalizeFormulaLatex(
  raw: string,
  equationTag?: string,
): string {
  let s = (raw || "").trim();
  // Strip markdown fenced blocks
  const fence = s.match(/^```(?:latex|tex|math)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fence) s = fence[1].trim();
  // Strip outer $$ ... $$ or \[ ... \]
  if (s.startsWith("$$") && s.endsWith("$$") && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith("\\[") && s.endsWith("\\]") && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith("\\(") && s.endsWith("\\)") && s.length > 4) {
    s = s.slice(2, -2).trim();
  }
  // Remove unsupported LaTeX environments that KaTeX rejects in favor of aligned
  s = s
    .replace(/\\begin\{equation\*?\}/g, "")
    .replace(/\\end\{equation\*?\}/g, "")
    .replace(/\\begin\{eqnarray\*?\}/g, "\\begin{aligned}")
    .replace(/\\end\{eqnarray\*?\}/g, "\\end{aligned}")
    .replace(/\\begin\{align\*?\}/g, "\\begin{aligned}")
    .replace(/\\end\{align\*?\}/g, "\\end{aligned}")
    .replace(/\\begin\{multline\*?\}/g, "\\begin{aligned}")
    .replace(/\\end\{multline\*?\}/g, "\\end{aligned}")
    .replace(/\\label\{[^}]*\}/g, "")
    .trim();

  const tagVal = normalizeTagDigits(equationTag);
  if (tagVal) {
    // Strip trailing literal "(4)" outside \tag if model forgot \tag{}
    const escapedTag = tagVal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const trailingLiteralTag = new RegExp(
      `(?:\\\\quad|\\\\qquad|\\s|,)*\\(\\s*${escapedTag}\\s*\\)\\s*$`,
    );
    if (!/\\tag\s*\{/.test(s)) {
      if (trailingLiteralTag.test(s)) {
        s = s.replace(trailingLiteralTag, "").trim();
      }
      if (s) s = `${s} \\tag{${tagVal}}`;
    }
  }
  return s;
}

function extractCoreTokensFromRaw(
  rawText: string,
  equationTag?: string,
): {
  identifiers: Set<string>;
  numbers: Set<string>;
  hasRelation: boolean;
  hasBigOp: boolean;
} {
  let clean = (rawText || "").normalize("NFKC");
  const tagVal = normalizeTagDigits(equationTag);
  if (tagVal) {
    const escaped = tagVal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    clean = clean.replace(new RegExp(`\\(\\s*${escaped}\\s*\\)`, "g"), " ");
  }

  const identifiers = new Set<string>();
  const numbers = new Set<string>();
  let hasRelation = /[=<>≤≥≠≈∈⊂⊆]/.test(clean);
  let hasBigOp = /[∑∏∫]/.test(clean);

  for (const ch of clean) {
    const mapped = GREEK_AND_SYMBOL_MAP[ch];
    if (mapped) {
      if (["sum", "prod", "int"].includes(mapped)) hasBigOp = true;
      else if (
        ["le", "ge", "neq", "approx", "in", "subset", "subseteq"].includes(
          mapped,
        )
      )
        hasRelation = true;
      else if (/^[A-Za-z]+$/.test(mapped))
        identifiers.add(mapped.toLowerCase());
    }
  }

  // Extract ASCII words/letters (split multi-letter words into known math funcs vs single vars)
  for (const m of clean.matchAll(/[A-Za-z]+/g)) {
    const w = m[0];
    if (w.length <= 2) {
      for (const c of w) identifiers.add(c.toLowerCase());
    } else if (
      /^(?:sin|cos|tan|log|exp|min|max|arg|sup|inf|lim|det|var|cov|tr|dim|sgn|mod|where|for|and|if|else|otherwise)$/i.test(
        w,
      )
    ) {
      identifiers.add(w.toLowerCase());
    } else {
      // PDF math extraction often concatenates adjacent variables like "xiy" or "cosθ"
      identifiers.add(w.toLowerCase());
      for (const c of w.slice(0, 6)) identifiers.add(c.toLowerCase());
    }
  }

  for (const m of clean.matchAll(/\d+(?:\.\d+)?/g)) {
    numbers.add(m[0]);
  }

  return { identifiers, numbers, hasRelation, hasBigOp };
}

function extractCoreTokensFromLatex(latex: string): {
  identifiers: Set<string>;
  numbers: Set<string>;
  hasRelation: boolean;
  hasBigOp: boolean;
} {
  // Remove \tag{...} before token extraction so equation tag isn't counted as formula body
  const body = latex.replace(/\\tag\*?\s*\{[^}]*\}/g, " ");
  const identifiers = new Set<string>();
  const numbers = new Set<string>();
  let hasRelation = /[=<>]/.test(body);
  let hasBigOp = false;

  // Collect LaTeX command names
  for (const m of body.matchAll(/\\([A-Za-z]+)/g)) {
    const rawCmd = m[1];
    const cmd = LATEX_SYNONYMS[rawCmd] || rawCmd;
    if (["sum", "prod", "int"].includes(cmd)) {
      hasBigOp = true;
      continue;
    }
    if (
      [
        "le",
        "ge",
        "neq",
        "approx",
        "equiv",
        "sim",
        "simeq",
        "propto",
        "in",
        "notin",
        "subset",
        "subseteq",
        "supset",
      ].includes(cmd)
    ) {
      hasRelation = true;
      continue;
    }
    if (LATEX_FORMATTING_CMDS.has(rawCmd)) continue;
    identifiers.add(cmd.toLowerCase());
  }

  // Strip commands (keeping arguments) to collect variable letters & numbers
  const stripped = body.replace(/\\[A-Za-z]+/g, " ");
  for (const m of stripped.matchAll(/[A-Za-z]+/g)) {
    const w = m[0].toLowerCase();
    identifiers.add(w);
    for (const c of w) identifiers.add(c);
  }
  for (const m of stripped.matchAll(/\d+(?:\.\d+)?/g)) {
    numbers.add(m[0]);
  }

  return { identifiers, numbers, hasRelation, hasBigOp };
}

/**
 * Strictly validate a reconstructed display formula with KaTeX (`throwOnError: true`)
 * AND cross-check its symbols, numbers, operators, and equation tag against the PDF's
 * extracted formula text.
 */
export function validateFormulaLatex(
  candidateLatex: string,
  rawPdfText: string,
  equationTag?: string,
): FormulaValidation {
  const latex = normalizeFormulaLatex(candidateLatex, equationTag);
  const reasons: string[] = [];

  if (!latex) {
    return { ok: false, latex: "", reasons: ["输出公式为空"], recall: 0 };
  }
  if (/[\uFFFD\uFFFF\x00-\x08\x0B\x0C\x0E-\x1F]/.test(latex)) {
    reasons.push("公式包含非法控制字符或乱码");
  }
  if (latex.length > Math.max(1200, rawPdfText.length * 10 + 300)) {
    reasons.push("输出长度异常偏长，疑似包含冗余说明或重复公式");
  }
  if (
    /(?:here is|the formula|latex:|converted|公式如下|结果如下|无法识别|cannot parse|unreadable)/i.test(
      latex,
    )
  ) {
    reasons.push("公式中混入了说明性文字，请仅输出纯 LaTeX 数学表达式");
  }

  // 1. Strict KaTeX compilation check
  try {
    katex.renderToString(latex, {
      displayMode: true,
      throwOnError: true,
      strict: "ignore",
      trust: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    reasons.push(`KaTeX 语法编译失败: ${msg.slice(0, 180)}`);
  }

  // 2. Equation tag fidelity check
  const expectedTag = normalizeTagDigits(equationTag);
  if (expectedTag) {
    const tagMatch = latex.match(/\\tag\*?\s*\{([^}]+)\}/);
    if (!tagMatch) {
      reasons.push(`缺少公式编号 \\tag{${expectedTag}}`);
    } else if (normalizeTagDigits(tagMatch[1]) !== expectedTag) {
      reasons.push(
        `公式编号不匹配：期望 \\tag{${expectedTag}}，实际为 \\tag{${tagMatch[1]}}`,
      );
    }
  }

  // 3. Cross-check symbols, numbers & structural operators against raw PDF text
  const rawToks = extractCoreTokensFromRaw(rawPdfText, equationTag);
  const texToks = extractCoreTokensFromLatex(latex);

  // Measure recall on core single-char variables & known Greek letters + numbers
  const coreRaw: string[] = [];
  for (const id of rawToks.identifiers) {
    if (
      id.length === 1 ||
      Object.values(GREEK_AND_SYMBOL_MAP)
        .map((x) => x.toLowerCase())
        .includes(id)
    ) {
      coreRaw.push(id);
    }
  }
  const missingNums: string[] = [];
  for (const num of rawToks.numbers) {
    if (!texToks.numbers.has(num)) {
      missingNums.push(num);
    }
  }
  const missingIds: string[] = [];
  for (const id of coreRaw) {
    if (!texToks.identifiers.has(id)) {
      missingIds.push(id);
    }
  }

  const totalCore = coreRaw.length + rawToks.numbers.size;
  const matchedCore =
    coreRaw.length -
    missingIds.length +
    (rawToks.numbers.size - missingNums.length);
  const recall = totalCore > 0 ? matchedCore / totalCore : 1;

  if (totalCore >= 3 && recall < 0.62) {
    const missPreview = [
      ...missingIds.slice(0, 6),
      ...missingNums.slice(0, 4),
    ].join(", ");
    reasons.push(
      `与原文公式符号匹配度偏低 (${Math.round(recall * 100)}%)，可能遗漏符号: ${missPreview}`,
    );
  }
  if (rawToks.hasRelation && !texToks.hasRelation && rawPdfText.length >= 8) {
    reasons.push("原文公式包含等号或不等号关系符，但转换结果缺少对应关系符");
  }
  if (rawToks.hasBigOp && !texToks.hasBigOp) {
    reasons.push("原文公式包含求和/连乘/积分等大运算符，但转换结果遗漏了");
  }

  return {
    ok: reasons.length === 0,
    latex,
    reasons,
    recall,
  };
}

/**
 * Reconstruct a display formula into verified LaTeX with up to 3 rounds of
 * KaTeX compilation + symbol cross-checking. If all 3 rounds fail, returns
 * `{ ok: false }` so the caller gracefully keeps the cropped formula image.
 */
export async function reconstructFormulaWithCheck(
  input: Omit<
    FormulaAttemptRequest,
    "round" | "previousAttempt" | "errorFeedback"
  >,
  requester: FormulaRequester,
  signal: AbortSignal,
  maxRounds = MAX_FORMULA_ROUNDS,
): Promise<{
  ok: boolean;
  latex?: string;
  rounds: number;
  lastError?: string;
}> {
  const limit = Math.max(1, Math.min(MAX_FORMULA_ROUNDS, maxRounds));
  let previousAttempt = "";
  let errorFeedback = "";

  for (let round = 1; round <= limit; round++) {
    signal.throwIfAborted();
    let resp: FormulaAttemptResponse | null = null;
    try {
      resp = await requester(
        {
          ...input,
          round,
          previousAttempt: previousAttempt || undefined,
          errorFeedback: errorFeedback || undefined,
        },
        signal,
      );
    } catch (err) {
      if (signal.aborted) throw err;
      errorFeedback = err instanceof Error ? err.message : "请求失败";
      if (round === limit) {
        return { ok: false, rounds: round, lastError: errorFeedback };
      }
      continue;
    }

    if (!resp || !resp.latex?.trim()) {
      errorFeedback = "上轮未返回有效的 LaTeX 公式内容";
      if (round === limit) {
        return { ok: false, rounds: round, lastError: errorFeedback };
      }
      continue;
    }

    const check = validateFormulaLatex(
      resp.latex,
      input.rawText,
      input.equationTag,
    );
    previousAttempt = check.latex || resp.latex;

    // If deterministic validation passes AND (model isn't explicitly flagging low confidence
    // OR we already ran a verification refinement round with high recall >= 0.8), accept!
    const lowConfNeedsRefine =
      resp.confidence === "low" && round < limit && check.recall < 0.92;
    if (check.ok && !lowConfNeedsRefine) {
      return { ok: true, latex: check.latex, rounds: round };
    }

    errorFeedback = check.reasons.length
      ? check.reasons.join("；")
      : `模型置信度偏低 (${resp.notes || "请对照原文符号与上下文核查上下标、分式与条件分支"})`;
  }

  return {
    ok: false,
    rounds: limit,
    lastError: errorFeedback || "三轮校验均未通过，已回退为图片",
  };
}
