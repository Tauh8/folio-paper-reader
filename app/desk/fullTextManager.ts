import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import type { Paper, Source } from "./data.ts";
import {
  canAcceptModelSkip,
  formatTranslationBatch,
  isModelSkipResponse,
  isStructurallyNonTranslatable,
  packTranslationBatches,
  parseTranslationBatchStream,
  translatableBlocks,
  type FullTextDocument,
  type MarkdownBlock,
} from "./pdfMarkdown.ts";
import {
  MAX_FORMULA_ROUNDS,
  reconstructFormulaWithCheck,
  type FormulaAttemptRequest,
  type FormulaAttemptResponse,
} from "./formulaLatex.ts";
import { streamAI, streamBatchTranslate } from "./translationStream.ts";
import { desktopStore } from "./workspace.ts";

export type FullTextPhase =
  | "idle"
  | "loading"
  | "extracting"
  | "translating"
  | "paused"
  | "ready"
  | "error";

export type FullTextViewMode = "pdf" | "split" | "bilingual";

export type FullTextPrefs = {
  lang: string;
  academic: boolean;
  fontSize: number;
};

export type FullTextJobSnapshot = {
  paperId: string;
  document: FullTextDocument | null;
  phase: FullTextPhase;
  error: string;
  streamingIds: string[];
  cacheChecked: boolean;
  desiredView: FullTextViewMode;
  formulaDone: number;
  formulaTotal: number;
  completionSeq: number;
  cacheReadySeq: number;
};

export const FULLTEXT_TRANSLATE_CONCURRENCY = 10;
export const FULLTEXT_WEB_CONCURRENCY = 6;
export const FULLTEXT_FORMULA_CONCURRENCY = 4;

const BATCH_MAX_CHARS = 1600;
const BATCH_MAX_BLOCKS = 5;
const BATCH_WAVE_SIZE = 40;
const SINGLE_STREAM_IDLE_MS = 40_000;
const BATCH_STREAM_IDLE_MS = 50_000;
const FORMULA_ATTEMPT_TIMEOUT_MS = 28_000;

export function isFatalTranslateError(msg: string): boolean {
  return /鉴权|API Key|密钥|配置|余额|上限|已暂停|401|402|403|503/.test(msg);
}

/**
 * Extract only blocks whose translation section has finished streaming (because a
 * subsequent `[[B:...]]` marker has already started) so UI updates happen cleanly
 * block-by-block with zero token-level DOM jitter.
 */
export function completedBlocksFromPartial(
  partial: string,
  orderedIds: string[],
): Record<string, string> {
  const parsed = parseTranslationBatchStream(partial, orderedIds);
  const completed: Record<string, string> = {};
  const seen = orderedIds.filter((id) => parsed[id] !== undefined);
  for (let i = 0; i < seen.length - 1; i++) {
    const id = seen[i];
    const val = parsed[id]?.trim();
    if (val) completed[id] = val;
  }
  return completed;
}

function assetBase(pid: string) {
  return "/api/library/papers/" + encodeURIComponent(pid) + "/translation";
}

async function fetchCachedDoc(
  pid: string,
  signal: AbortSignal,
): Promise<FullTextDocument | null> {
  if (!desktopStore()) return null;
  const r = await fetch(assetBase(pid), { cache: "no-store", signal });
  if (!r.ok) return null;
  const data = (await r.json()) as {
    exists?: boolean;
    doc?: FullTextDocument;
  };
  return data.exists && data.doc?.blocks?.length ? data.doc : null;
}

export async function saveCachedDoc(pid: string, doc: FullTextDocument) {
  if (!desktopStore()) return;
  await fetch(assetBase(pid), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Reader-Action": "1",
    },
    body: JSON.stringify(doc),
  }).catch(() => {});
}

async function clearCachedDoc(pid: string) {
  if (!desktopStore()) return;
  await fetch(assetBase(pid), {
    method: "DELETE",
    headers: { "X-Reader-Action": "1" },
  }).catch(() => {});
}

async function uploadAsset(
  pid: string,
  asset: string,
  blob: Blob,
  signal: AbortSignal,
): Promise<string> {
  const url = assetBase(pid) + "/assets/" + encodeURIComponent(asset);
  const r = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "image/png",
      "X-Reader-Action": "1",
    },
    body: blob,
    signal,
  });
  if (!r.ok) throw new Error("保存图表图片失败");
  const data = (await r.json()) as { url?: string };
  return data.url || url;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  parentSignal: AbortSignal,
  timeoutMs: number,
): Promise<Response> {
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort(parentSignal.reason);
  if (parentSignal.aborted) {
    ctrl.abort(parentSignal.reason);
  } else {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

async function imageUrlToDataUrl(
  url: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!url) return undefined;
  if (url.startsWith("data:image/png;base64,")) return url;
  try {
    const resp = await fetchWithTimeout(url, {}, signal, 10_000);
    if (!resp.ok) return undefined;
    const blob = await resp.blob();
    return await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || "") || undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}

async function requestFormulaLatex(
  req: FormulaAttemptRequest,
  signal: AbortSignal,
): Promise<FormulaAttemptResponse | null> {
  const resp = await fetchWithTimeout(
    "/api/reader/formula",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    },
    signal,
    FORMULA_ATTEMPT_TIMEOUT_MS,
  );
  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(errBody.error || `公式转换失败 (${resp.status})`);
  }
  const data = (await resp.json()) as {
    latex?: string;
    confidence?: "high" | "medium" | "low";
    notes?: string;
  };
  return {
    latex: typeof data.latex === "string" ? data.latex : "",
    confidence: data.confidence,
    notes: data.notes,
  };
}

function findPendingFormulas(blocks: MarkdownBlock[]) {
  return blocks
    .map((b, idx) => ({ b, idx }))
    .filter(
      ({ b }) =>
        b.kind === "formula" &&
        !b.formulaLatex &&
        (b.formulaRounds ?? 0) < MAX_FORMULA_ROUNDS &&
        b.text.trim().length > 0,
    );
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

type PaperFullTextJob = {
  paperId: string;
  document: FullTextDocument | null;
  phase: FullTextPhase;
  error: string;
  streamingIds: string[];
  cacheChecked: boolean;
  desiredView: FullTextViewMode;
  formulaDone: number;
  formulaTotal: number;
  completionSeq: number;
  cacheReadySeq: number;
  runToken: number;
  preloadInFlight: boolean;
  dirty: boolean;
  extractCtrl: AbortController | null;
  translateCtrl: AbortController | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  listeners: Set<() => void>;
  snapshot: FullTextJobSnapshot;
};

const jobs = new Map<string, PaperFullTextJob>();
const idleSnapshots = new Map<string, FullTextJobSnapshot>();

function makeSnapshot(job: PaperFullTextJob): FullTextJobSnapshot {
  return {
    paperId: job.paperId,
    document: job.document,
    phase: job.phase,
    error: job.error,
    streamingIds: job.streamingIds,
    cacheChecked: job.cacheChecked,
    desiredView: job.desiredView,
    formulaDone: job.formulaDone,
    formulaTotal: job.formulaTotal,
    completionSeq: job.completionSeq,
    cacheReadySeq: job.cacheReadySeq,
  };
}

function ensureJob(paperId: string): PaperFullTextJob {
  const existing = jobs.get(paperId);
  if (existing) return existing;
  const job: PaperFullTextJob = {
    paperId,
    document: null,
    phase: "idle",
    error: "",
    streamingIds: [],
    cacheChecked: false,
    desiredView: "pdf",
    formulaDone: 0,
    formulaTotal: 0,
    completionSeq: 0,
    cacheReadySeq: 0,
    runToken: 0,
    preloadInFlight: false,
    dirty: false,
    extractCtrl: null,
    translateCtrl: null,
    saveTimer: null,
    listeners: new Set(),
    snapshot: {
      paperId,
      document: null,
      phase: "idle",
      error: "",
      streamingIds: [],
      cacheChecked: false,
      desiredView: "pdf",
      formulaDone: 0,
      formulaTotal: 0,
      completionSeq: 0,
      cacheReadySeq: 0,
    },
  };
  jobs.set(paperId, job);
  idleSnapshots.delete(paperId);
  return job;
}

function emit(job: PaperFullTextJob) {
  job.snapshot = makeSnapshot(job);
  for (const listener of job.listeners) {
    listener();
  }
}

function scheduleSave(job: PaperFullTextJob) {
  job.dirty = true;
  if (!job.document) return;
  if (job.saveTimer) clearTimeout(job.saveTimer);
  job.saveTimer = setTimeout(() => {
    job.saveTimer = null;
    if (job.document && job.dirty) {
      job.dirty = false;
      void saveCachedDoc(job.paperId, job.document);
    }
  }, 500);
}

async function flushSave(job: PaperFullTextJob) {
  if (job.saveTimer) {
    clearTimeout(job.saveTimer);
    job.saveTimer = null;
  }
  if (job.document && job.dirty) {
    job.dirty = false;
    await saveCachedDoc(job.paperId, job.document);
  }
}

export async function saveFullTextDocNow(paperId: string) {
  const job = jobs.get(paperId);
  if (!job?.document) return;
  if (job.saveTimer) {
    clearTimeout(job.saveTimer);
    job.saveTimer = null;
  }
  job.dirty = false;
  await saveCachedDoc(paperId, job.document);
}

export function getFullTextSnapshot(paperId: string): FullTextJobSnapshot {
  const existing = jobs.get(paperId);
  if (existing) return existing.snapshot;
  let snap = idleSnapshots.get(paperId);
  if (!snap) {
    snap = {
      paperId,
      document: null,
      phase: "idle",
      error: "",
      streamingIds: [],
      cacheChecked: false,
      desiredView: "pdf",
      formulaDone: 0,
      formulaTotal: 0,
      completionSeq: 0,
      cacheReadySeq: 0,
    };
    idleSnapshots.set(paperId, snap);
  }
  return snap;
}

export function subscribeFullText(
  paperId: string,
  listener: () => void,
): () => void {
  const job = ensureJob(paperId);
  job.listeners.add(listener);
  return () => {
    job.listeners.delete(listener);
  };
}

export function setFullTextDesiredView(
  paperId: string,
  view: FullTextViewMode,
) {
  const job = ensureJob(paperId);
  if (job.desiredView === view) return;
  job.desiredView = view;
  emit(job);
}

export async function preloadFullTextCache(
  paper: Pick<Paper, "id">,
  totalPages: number,
  prefs: FullTextPrefs,
): Promise<boolean> {
  const job = ensureJob(paper.id);
  // Never interfere with an active or already-loaded job (e.g. returning after tab switch).
  if (job.document || job.phase !== "idle") {
    if (!job.cacheChecked) {
      job.cacheChecked = true;
      emit(job);
    }
    return job.phase === "ready";
  }
  if (job.preloadInFlight) return false;
  job.preloadInFlight = true;
  const ctrl = new AbortController();
  try {
    const cached = await fetchCachedDoc(paper.id, ctrl.signal);
    const live = ensureJob(paper.id);
    if (live.document || live.phase !== "idle") {
      live.cacheChecked = true;
      emit(live);
      return live.phase === "ready";
    }
    if (cached && cached.parsedPages >= totalPages) {
      const sameTarget =
        cached.language === prefs.lang && cached.academic === prefs.academic;
      if (sameTarget) {
        const rem = translatableBlocks(cached.blocks).filter(
          (b) => !b.translation?.trim(),
        );
        job.document = cached;
        if (!rem.length) {
          job.phase = "ready";
          job.cacheReadySeq += 1;
        }
        job.cacheChecked = true;
        emit(job);
        return !rem.length;
      }
    }
    job.cacheChecked = true;
    emit(job);
    return false;
  } catch {
    job.cacheChecked = true;
    emit(job);
    return false;
  } finally {
    job.preloadInFlight = false;
  }
}

export type StartFullTextOptions = {
  paper: Paper;
  totalPages: number;
  priorityPage: number;
  prefs: FullTextPrefs;
  source: Source;
  targetView?: FullTextViewMode;
  forceReparse?: boolean;
  /** Optional custom extractor for tests. */
  extractOverride?: (
    signal: AbortSignal,
  ) => Promise<{ pages: number; blocks: MarkdownBlock[] }>;
};

async function runTranslateQueue(
  job: PaperFullTextJob,
  token: number,
  seedDoc: FullTextDocument,
  targetPrefs: FullTextPrefs,
  priorityPage: number,
  source: Source,
) {
  if (job.runToken !== token) return;
  if (!source.configured) {
    job.phase = "paused";
    job.error = "请先在设置中配置模型与 API Key，即可开始全文翻译。";
    emit(job);
    return;
  }

  job.translateCtrl?.abort();
  const ctrl = new AbortController();
  job.translateCtrl = ctrl;

  const batches = packTranslationBatches(
    seedDoc.blocks,
    priorityPage,
    BATCH_MAX_CHARS,
    BATCH_MAX_BLOCKS,
  );
  const pendingFormulas = findPendingFormulas(seedDoc.blocks);

  if (!batches.length && !pendingFormulas.length) {
    job.error = "";
    job.streamingIds = [];
    job.formulaDone = 0;
    job.formulaTotal = 0;
    job.phase = "ready";
    job.completionSeq += 1;
    emit(job);
    return;
  }

  job.error = "";
  job.phase = "translating";
  job.formulaDone = 0;
  job.formulaTotal = pendingFormulas.length;
  emit(job);

  const activeStreaming = new Set<string>();
  const syncStreaming = () => {
    if (job.runToken !== token) return;
    job.streamingIds = [...activeStreaming];
    emit(job);
  };

  const applyTranslations = (
    updates: Record<string, string>,
    persist: boolean,
  ) => {
    if (job.runToken !== token || !job.document) return;
    const keys = Object.keys(updates);
    if (!keys.length) return;
    let changed = false;
    const nextBlocks = job.document.blocks.map((b) => {
      const tr = updates[b.id];
      if (tr === undefined) return b;
      if (isModelSkipResponse(tr)) {
        if (!canAcceptModelSkip(b)) return b;
        if (b.omitted && b.skipTranslate && b.translation === undefined) {
          return b;
        }
        changed = true;
        return {
          ...b,
          omitted: true,
          skipTranslate: true,
          translation: undefined,
        };
      }
      if (tr !== b.translation || b.omitted) {
        changed = true;
        return { ...b, omitted: undefined, translation: tr };
      }
      return b;
    });
    if (!changed) {
      if (persist && job.dirty) scheduleSave(job);
      return;
    }
    job.dirty = true;
    job.document = {
      ...job.document,
      language: targetPrefs.lang,
      academic: targetPrefs.academic,
      model: source.model || job.document.model,
      updatedAt: Date.now(),
      blocks: nextBlocks,
    };
    if (persist) scheduleSave(job);
    emit(job);
  };

  const applyFormulaResult = (
    blockId: string,
    latex: string | undefined,
    rounds: number,
  ) => {
    if (job.runToken !== token || !job.document) return;
    let changed = false;
    const nextBlocks = job.document.blocks.map((b) => {
      if (b.id !== blockId) return b;
      changed = true;
      return {
        ...b,
        formulaLatex: latex,
        formulaRounds: rounds,
      };
    });
    if (changed) {
      job.document = {
        ...job.document,
        updatedAt: Date.now(),
        blocks: nextBlocks,
      };
      scheduleSave(job);
    }
    job.formulaDone = Math.min(job.formulaTotal, job.formulaDone + 1);
    emit(job);
  };

  // Formula workers run concurrently with text translation with strict per-attempt timeouts.
  let nextFormulaIdx = 0;
  const formulaTask = pendingFormulas.length
    ? Promise.all(
        Array.from(
          {
            length: Math.min(
              FULLTEXT_FORMULA_CONCURRENCY,
              pendingFormulas.length,
            ),
          },
          async () => {
            while (!ctrl.signal.aborted && job.runToken === token) {
              const slot = nextFormulaIdx++;
              if (slot >= pendingFormulas.length) break;
              const { b, idx } = pendingFormulas[slot];
              try {
                const prevText = seedDoc.blocks
                  .slice(Math.max(0, idx - 2), idx)
                  .filter((x) => x.kind === "paragraph" || x.kind === "heading")
                  .map((x) => x.text)
                  .join(" ")
                  .slice(-320);
                const nextText = seedDoc.blocks
                  .slice(idx + 1, Math.min(seedDoc.blocks.length, idx + 3))
                  .filter((x) => x.kind === "paragraph")
                  .map((x) => x.text)
                  .join(" ")
                  .slice(0, 320);
                const imageDataUrl = b.image?.url
                  ? await imageUrlToDataUrl(b.image.url, ctrl.signal)
                  : undefined;
                const outcome = await reconstructFormulaWithCheck(
                  {
                    rawText: b.text,
                    equationTag: b.formulaTag,
                    contextBefore: prevText,
                    contextAfter: nextText,
                    imageDataUrl,
                  },
                  requestFormulaLatex,
                  ctrl.signal,
                  MAX_FORMULA_ROUNDS,
                );
                if (!ctrl.signal.aborted && job.runToken === token) {
                  applyFormulaResult(
                    b.id,
                    outcome.ok ? outcome.latex : undefined,
                    outcome.rounds,
                  );
                }
              } catch {
                if (!ctrl.signal.aborted && job.runToken === token) {
                  applyFormulaResult(b.id, undefined, MAX_FORMULA_ROUNDS);
                }
              }
            }
          },
        ),
      )
    : Promise.resolve();

  let firstError = "";
  let fatalError = "";

  const recordError = (msg: string, forceFatal = false) => {
    if (!firstError) firstError = msg;
    if (forceFatal || isFatalTranslateError(msg)) {
      if (!fatalError) fatalError = msg;
      ctrl.abort();
    }
  };

  const translateSingleFallback = async (block: MarkdownBlock) => {
    activeStreaming.add(block.id);
    syncStreaming();
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (ctrl.signal.aborted || job.runToken !== token) return;
        try {
          const out = await streamAI(
            "translate",
            {
              text: block.text,
              language: targetPrefs.lang,
              academic: targetPrefs.academic,
            },
            ctrl.signal,
            () => {},
            SINGLE_STREAM_IDLE_MS,
          );
          if (!ctrl.signal.aborted && job.runToken === token && out.trim()) {
            applyTranslations({ [block.id]: out.trim() }, true);
          }
          return;
        } catch (e) {
          if (ctrl.signal.aborted || job.runToken !== token) return;
          const msg =
            e instanceof Error ? e.message : "全文翻译请求失败，请重试。";
          if (isFatalTranslateError(msg) || attempt >= 2) {
            recordError(msg);
            return;
          }
          await waitAbortable(attempt === 0 ? 700 : 1800, ctrl.signal);
        }
      }
    } finally {
      activeStreaming.delete(block.id);
      syncStreaming();
    }
  };

  const translateSingleBatch = async (batch: MarkdownBlock[]) => {
    const ids = batch.map((b) => b.id);
    for (const id of ids) activeStreaming.add(id);
    syncStreaming();
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (ctrl.signal.aborted || job.runToken !== token) return;
        const committed = new Set<string>();
        try {
          const prompt = formatTranslationBatch(batch);
          const raw = await streamAI(
            "translate",
            {
              mode: "blocks",
              text: prompt,
              language: targetPrefs.lang,
              academic: targetPrefs.academic,
            },
            ctrl.signal,
            (partial) => {
              const done = completedBlocksFromPartial(partial, ids);
              const fresh: Record<string, string> = {};
              for (const [bid, text] of Object.entries(done)) {
                if (!committed.has(bid)) {
                  committed.add(bid);
                  fresh[bid] = text;
                }
              }
              if (Object.keys(fresh).length) {
                applyTranslations(fresh, false);
              }
            },
            SINGLE_STREAM_IDLE_MS,
          );
          const finalParsed = parseTranslationBatchStream(raw, ids);
          applyTranslations(finalParsed, true);

          for (const block of batch) {
            if (ctrl.signal.aborted || job.runToken !== token) break;
            const val = finalParsed[block.id]?.trim();
            if (
              !val ||
              (isModelSkipResponse(val) && !canAcceptModelSkip(block))
            ) {
              await translateSingleFallback(block);
            }
          }
          return;
        } catch (e) {
          if (ctrl.signal.aborted || job.runToken !== token) return;
          const msg =
            e instanceof Error ? e.message : "全文翻译请求失败，请重试。";
          if (isFatalTranslateError(msg) || attempt >= 2) {
            recordError(msg);
            return;
          }
          await waitAbortable(attempt === 0 ? 700 : 1800, ctrl.signal);
        }
      }
    } finally {
      for (const id of ids) activeStreaming.delete(id);
      syncStreaming();
    }
  };

  const runParallelSingleBatches = async (list: MarkdownBlock[][]) => {
    if (!list.length) return;
    let nextIdx = 0;
    const concurrency = Math.min(FULLTEXT_WEB_CONCURRENCY, list.length);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (!ctrl.signal.aborted && job.runToken === token) {
          const idx = nextIdx++;
          if (idx >= list.length) break;
          await translateSingleBatch(list[idx]);
        }
      }),
    );
  };

  const runMultiplexedBatches = async () => {
    const missedBlocks: MarkdownBlock[] = [];
    for (
      let start = 0;
      start < batches.length && !ctrl.signal.aborted && job.runToken === token;
      start += BATCH_WAVE_SIZE
    ) {
      const wave = batches.slice(start, start + BATCH_WAVE_SIZE);
      const batchById = new Map<
        string,
        { batch: MarkdownBlock[]; ids: string[]; committed: Set<string> }
      >();
      const finishedBatchIds = new Set<string>();
      const failedBatchIds = new Set<string>();
      const payloadBatches = wave.map((batch, i) => {
        const bid = `w${start + i}`;
        const ids = batch.map((b) => b.id);
        batchById.set(bid, { batch, ids, committed: new Set() });
        for (const id of ids) activeStreaming.add(id);
        return { id: bid, text: formatTranslationBatch(batch) };
      });
      syncStreaming();

      let fallbackWave = false;
      try {
        await streamBatchTranslate(
          {
            batches: payloadBatches,
            language: targetPrefs.lang,
            academic: targetPrefs.academic,
            concurrency: Math.min(FULLTEXT_TRANSLATE_CONCURRENCY, wave.length),
          },
          ctrl.signal,
          {
            onReset: (bid) => {
              batchById.get(bid)?.committed.clear();
            },
            onDelta: (bid, partial) => {
              const entry = batchById.get(bid);
              if (!entry) return;
              const done = completedBlocksFromPartial(partial, entry.ids);
              const fresh: Record<string, string> = {};
              for (const [blockId, text] of Object.entries(done)) {
                if (!entry.committed.has(blockId)) {
                  entry.committed.add(blockId);
                  fresh[blockId] = text;
                }
              }
              if (Object.keys(fresh).length) {
                applyTranslations(fresh, false);
              }
            },
            onDone: (bid, content) => {
              finishedBatchIds.add(bid);
              const entry = batchById.get(bid);
              if (!entry) return;
              const finalParsed = parseTranslationBatchStream(
                content,
                entry.ids,
              );
              applyTranslations(finalParsed, true);
              for (const id of entry.ids) activeStreaming.delete(id);
              syncStreaming();
              for (const block of entry.batch) {
                const val = finalParsed[block.id]?.trim();
                if (
                  !val ||
                  (isModelSkipResponse(val) && !canAcceptModelSkip(block))
                ) {
                  missedBlocks.push(block);
                }
              }
            },
            onError: (bid, errMsg, fatal) => {
              failedBatchIds.add(bid);
              const entry = batchById.get(bid);
              if (entry) {
                for (const id of entry.ids) activeStreaming.delete(id);
                syncStreaming();
              }
              recordError(errMsg, fatal);
            },
          },
          BATCH_STREAM_IDLE_MS,
        );
      } catch (e) {
        if (!ctrl.signal.aborted && job.runToken === token) {
          const status = (e as { status?: number })?.status;
          const msg =
            e instanceof Error ? e.message : "全文翻译请求失败，请重试。";
          if (isFatalTranslateError(msg)) {
            recordError(msg, true);
          } else if (status === 400 || status === 404 || status === 422) {
            fallbackWave = true;
          } else {
            // Stream interrupted mid-wave: recover unfinished batches via fallback workers.
            fallbackWave = true;
            if (!firstError) firstError = msg;
          }
        }
      } finally {
        for (const entry of batchById.values()) {
          for (const id of entry.ids) activeStreaming.delete(id);
        }
        syncStreaming();
      }

      if (
        (fallbackWave ||
          finishedBatchIds.size + failedBatchIds.size < wave.length) &&
        !ctrl.signal.aborted &&
        !fatalError &&
        job.runToken === token
      ) {
        const unfinished: MarkdownBlock[][] = [];
        for (const [bid, entry] of batchById.entries()) {
          if (!finishedBatchIds.has(bid) && !failedBatchIds.has(bid)) {
            unfinished.push(entry.batch);
          }
        }
        if (unfinished.length) {
          await runParallelSingleBatches(unfinished);
        }
      }
    }

    if (
      missedBlocks.length &&
      !ctrl.signal.aborted &&
      !fatalError &&
      job.runToken === token
    ) {
      let nextMiss = 0;
      const recoverConc = Math.min(
        FULLTEXT_WEB_CONCURRENCY,
        missedBlocks.length,
      );
      await Promise.all(
        Array.from({ length: recoverConc }, async () => {
          while (!ctrl.signal.aborted && job.runToken === token) {
            const idx = nextMiss++;
            if (idx >= missedBlocks.length) break;
            await translateSingleFallback(missedBlocks[idx]);
          }
        }),
      );
    }
  };

  const textTask = batches.length
    ? desktopStore()
      ? runMultiplexedBatches()
      : runParallelSingleBatches(batches)
    : Promise.resolve();

  await Promise.all([textTask, formulaTask]);

  if (job.runToken !== token) return;
  job.translateCtrl = null;
  job.streamingIds = [];
  await flushSave(job);
  if (job.runToken !== token) return;

  if (ctrl.signal.aborted && !fatalError) {
    job.phase = "paused";
    emit(job);
    return;
  }

  const latest = job.document;
  const remaining = latest
    ? translatableBlocks(latest.blocks).filter((b) => !b.translation?.trim())
    : [];

  if (fatalError) {
    job.error = fatalError;
    job.phase = "error";
    emit(job);
  } else if (remaining.length > 0) {
    job.error = firstError || "部分段落翻译未完成，请点击重试继续。";
    job.phase = "error";
    emit(job);
  } else {
    job.error = "";
    job.formulaDone = job.formulaTotal;
    job.phase = "ready";
    job.completionSeq += 1;
    emit(job);
  }
}

async function runExtractionAndTranslate(
  job: PaperFullTextJob,
  token: number,
  opts: StartFullTextOptions,
) {
  const { paper, totalPages, priorityPage, prefs, source, forceReparse } = opts;
  job.extractCtrl?.abort();
  job.translateCtrl?.abort();
  const ctrl = new AbortController();
  job.extractCtrl = ctrl;
  job.error = "";
  job.streamingIds = [];

  try {
    if (forceReparse) {
      await clearCachedDoc(paper.id);
      if (job.runToken !== token || ctrl.signal.aborted) return;
      job.document = null;
    } else {
      const existingReady =
        job.document &&
        job.document.paperId === paper.id &&
        job.document.parsedPages >= totalPages
          ? job.document
          : null;

      let cached = existingReady;
      if (!cached) {
        job.phase = "loading";
        emit(job);
        cached = await fetchCachedDoc(paper.id, ctrl.signal);
        if (job.runToken !== token || ctrl.signal.aborted) return;
      }

      if (cached && cached.parsedPages >= totalPages) {
        const sameTarget =
          cached.language === prefs.lang && cached.academic === prefs.academic;
        const prepared: FullTextDocument = sameTarget
          ? cached
          : {
              ...cached,
              language: prefs.lang,
              academic: prefs.academic,
              blocks: cached.blocks.map((b) => ({
                ...b,
                omitted: undefined,
                skipTranslate: isStructurallyNonTranslatable(b)
                  ? true
                  : undefined,
                translation: undefined,
              })),
            };
        job.document = prepared;
        job.cacheChecked = true;
        if (!sameTarget) {
          scheduleSave(job);
        }
        emit(job);
        await runTranslateQueue(
          job,
          token,
          prepared,
          prefs,
          priorityPage,
          source,
        );
        return;
      }
    }

    job.phase = "extracting";
    emit(job);

    let extractedPages = totalPages;
    let finalBlocks: MarkdownBlock[];

    if (opts.extractOverride) {
      const res = await opts.extractOverride(ctrl.signal);
      extractedPages = res.pages;
      finalBlocks = res.blocks;
    } else {
      // Open an independent PDFDocumentProxy owned by this job so switching tabs
      // never destroys the PDF document while extraction is still running.
      const [{ extractPdfToMarkdown }, { openPdf }] = await Promise.all([
        import("./pdfExtractor.ts"),
        import("./pdfDocument.ts"),
      ]);
      let ownDoc: PDFDocumentProxy | null = null;
      try {
        ownDoc = await openPdf(
          { id: paper.id, pdfUrl: paper.pdfUrl },
          ctrl.signal,
        );
        if (job.runToken !== token || ctrl.signal.aborted) return;
        extractedPages = ownDoc.numPages;
        const useBackendAssets = desktopStore();
        finalBlocks = await extractPdfToMarkdown({
          doc: ownDoc,
          pid: paper.id,
          pdfUrl: paper.pdfUrl,
          signal: ctrl.signal,
          saveAsset: useBackendAssets
            ? (asset, blob) => uploadAsset(paper.id, asset, blob, ctrl.signal)
            : undefined,
          onPage: ({ parsedPages, totalPages: pagesCount, blocks }) => {
            if (job.runToken !== token || ctrl.signal.aborted) return;
            job.document = {
              version: 1,
              paperId: paper.id,
              title: paper.title,
              pages: pagesCount,
              parsedPages,
              language: prefs.lang,
              academic: prefs.academic,
              model: source.model,
              updatedAt: Date.now(),
              blocks,
            };
            emit(job);
          },
        });
      } finally {
        void ownDoc?.destroy().catch(() => {});
      }
    }

    if (job.runToken !== token || ctrl.signal.aborted) return;

    const completed: FullTextDocument = {
      version: 1,
      paperId: paper.id,
      title: paper.title,
      pages: extractedPages,
      parsedPages: extractedPages,
      language: prefs.lang,
      academic: prefs.academic,
      model: source.model,
      updatedAt: Date.now(),
      blocks: finalBlocks,
    };
    job.document = completed;
    job.cacheChecked = true;
    job.dirty = false;
    await saveCachedDoc(paper.id, completed);
    if (job.runToken !== token || ctrl.signal.aborted) return;
    emit(job);

    await runTranslateQueue(job, token, completed, prefs, priorityPage, source);
  } catch (e) {
    if (job.runToken !== token || ctrl.signal.aborted) return;
    job.error = e instanceof Error ? e.message : "解析 PDF 结构失败，请重试。";
    job.phase = "error";
    emit(job);
  } finally {
    if (job.extractCtrl === ctrl) {
      job.extractCtrl = null;
    }
  }
}

export function startFullTextTranslation(opts: StartFullTextOptions) {
  const job = ensureJob(opts.paper.id);
  const nextView =
    opts.targetView ?? (job.desiredView !== "pdf" ? job.desiredView : "split");
  job.desiredView = nextView;

  // Already actively running — just update target view and keep going without interrupting!
  if (
    !opts.forceReparse &&
    (job.phase === "loading" ||
      job.phase === "extracting" ||
      job.phase === "translating")
  ) {
    emit(job);
    return;
  }

  // Already 100% ready for the same target prefs — emit immediately.
  if (
    !opts.forceReparse &&
    job.phase === "ready" &&
    job.document &&
    job.document.parsedPages >= opts.totalPages &&
    job.document.language === opts.prefs.lang &&
    job.document.academic === opts.prefs.academic
  ) {
    const rem = translatableBlocks(job.document.blocks).filter(
      (b) => !b.translation?.trim(),
    );
    if (!rem.length) {
      emit(job);
      return;
    }
  }

  const token = ++job.runToken;
  emit(job);
  void runExtractionAndTranslate(job, token, opts);
}

export function cancelFullTextTranslation(paperId: string) {
  const job = ensureJob(paperId);
  job.runToken += 1;
  job.desiredView = "pdf";
  job.extractCtrl?.abort();
  job.extractCtrl = null;
  job.translateCtrl?.abort();
  job.translateCtrl = null;
  job.streamingIds = [];
  job.formulaDone = 0;
  job.formulaTotal = 0;
  if (
    job.phase === "loading" ||
    job.phase === "extracting" ||
    job.phase === "translating"
  ) {
    job.phase = "paused";
  }
  emit(job);
  void flushSave(job);
}

export function retranslateFullTextAll(opts: StartFullTextOptions) {
  const job = ensureJob(opts.paper.id);
  if (!job.document) {
    startFullTextTranslation(opts);
    return;
  }
  job.extractCtrl?.abort();
  job.translateCtrl?.abort();
  const token = ++job.runToken;
  const cleared: FullTextDocument = {
    ...job.document,
    language: opts.prefs.lang,
    academic: opts.prefs.academic,
    updatedAt: Date.now(),
    blocks: job.document.blocks.map((b) => ({
      ...b,
      omitted: undefined,
      skipTranslate: isStructurallyNonTranslatable(b) ? true : undefined,
      translation: undefined,
    })),
  };
  job.document = cleared;
  job.desiredView =
    opts.targetView ?? (job.desiredView !== "pdf" ? job.desiredView : "split");
  scheduleSave(job);
  emit(job);
  void runTranslateQueue(
    job,
    token,
    cleared,
    opts.prefs,
    opts.priorityPage,
    opts.source,
  );
}

export function reparseFullText(opts: StartFullTextOptions) {
  const job = ensureJob(opts.paper.id);
  job.extractCtrl?.abort();
  job.translateCtrl?.abort();
  const token = ++job.runToken;
  job.desiredView =
    opts.targetView ?? (job.desiredView !== "pdf" ? job.desiredView : "split");
  emit(job);
  void runExtractionAndTranslate(job, token, { ...opts, forceReparse: true });
}

export function retranslateFullTextBlock({
  paperId,
  blockId,
  prefs,
  source,
}: {
  paperId: string;
  blockId: string;
  prefs: FullTextPrefs;
  source: Source;
}) {
  const job = jobs.get(paperId);
  if (!job?.document || !source.configured) return;
  const target = job.document.blocks.find((b) => b.id === blockId);
  if (!target) return;
  const ctrl = new AbortController();
  const prevStreaming = new Set(job.streamingIds);
  prevStreaming.add(blockId);
  job.streamingIds = [...prevStreaming];
  emit(job);
  void (async () => {
    try {
      const out = await streamAI(
        "translate",
        {
          text: target.text,
          language: prefs.lang,
          academic: prefs.academic,
        },
        ctrl.signal,
        () => {},
        SINGLE_STREAM_IDLE_MS,
      );
      if (out.trim() && job.document) {
        job.document = {
          ...job.document,
          updatedAt: Date.now(),
          blocks: job.document.blocks.map((b) =>
            b.id === blockId ? { ...b, translation: out.trim() } : b,
          ),
        };
        scheduleSave(job);
      }
    } catch {
      /* keep prior translation on single-block retry failure */
    } finally {
      job.streamingIds = job.streamingIds.filter((id) => id !== blockId);
      emit(job);
      void flushSave(job);
    }
  })();
}

export function resetFullTextManagerForTests() {
  for (const job of jobs.values()) {
    job.extractCtrl?.abort();
    job.translateCtrl?.abort();
    if (job.saveTimer) clearTimeout(job.saveTimer);
  }
  jobs.clear();
  idleSnapshots.clear();
}
