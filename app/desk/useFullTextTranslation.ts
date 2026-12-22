"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { readLocal, saveLocal, type Paper, type Source } from "./data";
import { extractPdfToMarkdown } from "./pdfExtractor";
import {
  formatTranslationBatch,
  packTranslationBatches,
  parseTranslationBatchStream,
  serializeMarkdown,
  translatableBlocks,
  type FullTextDocument,
  type MarkdownBlock,
  type MarkdownExportMode,
} from "./pdfMarkdown";
import {
  MAX_FORMULA_ROUNDS,
  reconstructFormulaWithCheck,
  type FormulaAttemptRequest,
  type FormulaAttemptResponse,
} from "./formulaLatex";
import { streamAI } from "./translationStream";
import { desktopStore } from "./workspace";
import { buildZip, sanitizeFilename, triggerBlobDownload } from "./zipExport";

export type FullTextPhase =
  | "idle"
  | "loading"
  | "extracting"
  | "translating"
  | "paused"
  | "ready"
  | "error";

export type FullTextPrefs = {
  lang: string;
  academic: boolean;
  fontSize: number;
};

const prefKey = "reader-fulltext-prefs";
const allowedLangs = ["简体中文", "繁體中文", "English", "日本語"];

function loadPrefs(): FullTextPrefs {
  const saved = readLocal<Partial<FullTextPrefs>>(prefKey, {});
  const transPref = readLocal<{ lang?: string; academic?: boolean }>(
    "reader-translation",
    {},
  );
  const lang =
    saved.lang && allowedLangs.includes(saved.lang)
      ? saved.lang
      : transPref.lang && allowedLangs.includes(transPref.lang)
        ? transPref.lang
        : "简体中文";
  return {
    lang,
    academic: saved.academic ?? transPref.academic ?? true,
    fontSize:
      typeof saved.fontSize === "number" &&
      saved.fontSize >= 13 &&
      saved.fontSize <= 22
        ? saved.fontSize
        : 15,
  };
}

function assetBase(pid: string) {
  return "/api/library/papers/" + encodeURIComponent(pid) + "/translation";
}

async function fetchCachedDoc(pid: string, signal: AbortSignal) {
  if (!desktopStore()) return null;
  const r = await fetch(assetBase(pid), { cache: "no-store", signal });
  if (!r.ok) return null;
  const data = (await r.json()) as {
    exists?: boolean;
    doc?: FullTextDocument;
  };
  return data.exists && data.doc?.blocks?.length ? data.doc : null;
}

async function saveCachedDoc(pid: string, doc: FullTextDocument) {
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

function dataUrlToBytes(url: string): Uint8Array | null {
  const idx = url.indexOf(",");
  if (idx < 0) return null;
  try {
    const bin = atob(url.slice(idx + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function imageUrlToDataUrl(
  url: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!url) return undefined;
  if (url.startsWith("data:image/png;base64,")) return url;
  try {
    const resp = await fetch(url, { signal });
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
  const resp = await fetch("/api/reader/formula", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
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

/**
 * Extract only blocks whose translation section has finished streaming (because a
 * subsequent `[[B:...]]` marker has already started) so UI updates happen cleanly
 * block-by-block with zero token-level DOM jitter.
 */
function completedBlocksFromPartial(
  partial: string,
  orderedIds: string[],
): Record<string, string> {
  const parsed = parseTranslationBatchStream(partial, orderedIds);
  const completed: Record<string, string> = {};
  const seen = orderedIds.filter((id) => parsed[id] !== undefined);
  // Every seen block except the last currently-streaming one is already complete.
  for (let i = 0; i < seen.length - 1; i++) {
    const id = seen[i];
    const val = parsed[id]?.trim();
    if (val) completed[id] = val;
  }
  return completed;
}

export function useFullTextTranslation({
  active,
  doc,
  paper,
  currentPage,
  source,
  notify,
  onCacheComplete,
  onTranslationComplete,
}: {
  active: boolean;
  doc: PDFDocumentProxy | null;
  paper: Paper;
  currentPage: number;
  source: Source;
  notify: (msg: string) => void;
  onCacheComplete?: () => void;
  onTranslationComplete?: () => void;
}) {
  const [prefs, setPrefsState] = useState<FullTextPrefs>(loadPrefs);
  const [ftDoc, setFtDoc] = useState<FullTextDocument | null>(null);
  const [phase, setPhase] = useState<FullTextPhase>("idle");
  const [error, setError] = useState("");
  const [streamingIds, setStreamingIds] = useState<string[]>([]);
  const [cacheCheckedFor, setCacheCheckedFor] = useState("");

  const docRef = useRef<FullTextDocument | null>(null);
  const extractCtrl = useRef<AbortController | null>(null);
  const translateCtrl = useRef<AbortController | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageRef = useRef(currentPage);
  const sourceRef = useRef(source);
  const prefsRef = useRef(prefs);
  const onCacheCompleteRef = useRef(onCacheComplete);
  const onTranslationCompleteRef = useRef(onTranslationComplete);
  const startedForPaper = useRef("");

  useEffect(() => {
    pageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    sourceRef.current = source;
  }, [source]);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  useEffect(() => {
    onCacheCompleteRef.current = onCacheComplete;
    onTranslationCompleteRef.current = onTranslationComplete;
  }, [onCacheComplete, onTranslationComplete]);

  const updateDoc = useCallback(
    (
      updater:
        | FullTextDocument
        | null
        | ((prev: FullTextDocument | null) => FullTextDocument | null),
      persist = false,
    ) => {
      setFtDoc((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        docRef.current = next;
        if (persist && next) {
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(() => {
            saveTimer.current = null;
            if (docRef.current) void saveCachedDoc(paper.id, docRef.current);
          }, 500);
        }
        return next;
      });
    },
    [paper.id],
  );

  // Abort any in-flight extraction or translation cleanly when switching papers or unmounting.
  useEffect(() => {
    docRef.current = null;
    startedForPaper.current = "";
    return () => {
      extractCtrl.current?.abort();
      translateCtrl.current?.abort();
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [paper.id]);

  // Silently preload an already-completed local cache when the PDF opens so
  // switching into Split / Bilingual view is instant with zero loading flash.
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const ctrl = new AbortController();
    void fetchCachedDoc(paper.id, ctrl.signal)
      .then((cached) => {
        if (cancelled || docRef.current) return;
        if (cached && cached.parsedPages >= doc.numPages) {
          const targetPrefs = prefsRef.current;
          const sameTarget =
            cached.language === targetPrefs.lang &&
            cached.academic === targetPrefs.academic;
          if (sameTarget) {
            const rem = translatableBlocks(cached.blocks).filter(
              (b) => !b.translation?.trim(),
            );
            updateDoc(cached, false);
            if (!rem.length) {
              startedForPaper.current = paper.id;
              setPhase("ready");
              onCacheCompleteRef.current?.();
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCacheCheckedFor(paper.id);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [doc, paper.id, updateDoc]);

  const runTranslateQueue = useCallback(
    async (
      seedDoc: FullTextDocument,
      targetPrefs: FullTextPrefs,
      onlyBlockIds?: string[],
    ) => {
      if (!sourceRef.current.configured) {
        setPhase("paused");
        setError("请先在设置中配置模型与 API Key，即可开始全文翻译。");
        return;
      }
      translateCtrl.current?.abort();
      const ctrl = new AbortController();
      translateCtrl.current = ctrl;
      setError("");
      setPhase("translating");

      const blocks = onlyBlockIds
        ? seedDoc.blocks.filter((b) => onlyBlockIds.includes(b.id))
        : seedDoc.blocks;
      const batches = onlyBlockIds
        ? blocks.length
          ? [blocks]
          : []
        : packTranslationBatches(blocks, pageRef.current, 2200, 6);

      // Reconstruct display formulas into verified LaTeX (up to 3 rounds with KaTeX + symbol check;
      // falls back gracefully to the cropped formula image if 3 rounds still fail).
      const pendingFormulas = !onlyBlockIds
        ? seedDoc.blocks
            .map((b, idx) => ({ b, idx }))
            .filter(
              ({ b }) =>
                b.kind === "formula" &&
                !b.formulaLatex &&
                (b.formulaRounds ?? 0) < MAX_FORMULA_ROUNDS &&
                b.text.trim().length > 0,
            )
        : [];

      if (!batches.length && !pendingFormulas.length) {
        setPhase("ready");
        if (!onlyBlockIds) onTranslationCompleteRef.current?.();
        return;
      }

      const applyFormulaResult = (
        blockId: string,
        latex: string | undefined,
        rounds: number,
      ) => {
        updateDoc((prev) => {
          if (!prev) return prev;
          let changed = false;
          const nextBlocks = prev.blocks.map((b) => {
            if (b.id !== blockId) return b;
            changed = true;
            return {
              ...b,
              formulaLatex: latex,
              formulaRounds: rounds,
            };
          });
          return changed
            ? { ...prev, updatedAt: Date.now(), blocks: nextBlocks }
            : prev;
        }, true);
      };

      let nextFormulaIdx = 0;
      const formulaWorkers = pendingFormulas.length
        ? Array.from(
            { length: Math.min(2, pendingFormulas.length) },
            async () => {
              while (!ctrl.signal.aborted) {
                const slot = nextFormulaIdx++;
                if (slot >= pendingFormulas.length) break;
                const { b, idx } = pendingFormulas[slot];
                try {
                  const prevText = seedDoc.blocks
                    .slice(Math.max(0, idx - 2), idx)
                    .filter(
                      (x) => x.kind === "paragraph" || x.kind === "heading",
                    )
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
                  if (!ctrl.signal.aborted) {
                    applyFormulaResult(
                      b.id,
                      outcome.ok ? outcome.latex : undefined,
                      outcome.rounds,
                    );
                  }
                } catch {
                  if (!ctrl.signal.aborted) {
                    applyFormulaResult(b.id, undefined, MAX_FORMULA_ROUNDS);
                  }
                }
              }
            },
          )
        : [];

      const activeStreaming = new Set<string>();
      const syncStreaming = () => setStreamingIds([...activeStreaming]);
      let nextBatchIdx = 0;
      let firstError = "";

      const applyTranslations = (
        updates: Record<string, string>,
        persist: boolean,
      ) => {
        const keys = Object.keys(updates);
        if (!keys.length) return;
        updateDoc((prev) => {
          if (!prev) return prev;
          let changed = false;
          const nextBlocks = prev.blocks.map((b) => {
            const tr = updates[b.id];
            if (tr !== undefined && tr !== b.translation) {
              changed = true;
              return { ...b, translation: tr };
            }
            return b;
          });
          if (!changed) return prev;
          return {
            ...prev,
            language: targetPrefs.lang,
            academic: targetPrefs.academic,
            model: sourceRef.current.model || prev.model,
            updatedAt: Date.now(),
            blocks: nextBlocks,
          };
        }, persist);
      };

      const translateSingleFallback = async (block: MarkdownBlock) => {
        activeStreaming.add(block.id);
        syncStreaming();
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
          );
          if (!ctrl.signal.aborted && out.trim()) {
            applyTranslations({ [block.id]: out.trim() }, true);
          }
        } finally {
          activeStreaming.delete(block.id);
          syncStreaming();
        }
      };

      const translateBatch = async (batch: MarkdownBlock[]) => {
        const ids = batch.map((b) => b.id);
        const committed = new Set<string>();
        for (const id of ids) activeStreaming.add(id);
        syncStreaming();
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
              // Commit each finished block atomically (zero per-token DOM thrashing).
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
          );
          const finalParsed = parseTranslationBatchStream(raw, ids);
          applyTranslations(finalParsed, true);

          // Recover any block omitted by the model cleanly one-by-one.
          for (const block of batch) {
            if (ctrl.signal.aborted) break;
            if (!finalParsed[block.id]?.trim()) {
              await translateSingleFallback(block);
            }
          }
        } finally {
          for (const id of ids) activeStreaming.delete(id);
          syncStreaming();
        }
      };

      const concurrency = Math.min(3, batches.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (!ctrl.signal.aborted) {
          const idx = nextBatchIdx++;
          if (idx >= batches.length) break;
          try {
            await translateBatch(batches[idx]);
          } catch (e) {
            if (ctrl.signal.aborted) break;
            const msg =
              e instanceof Error ? e.message : "全文翻译请求失败，请重试。";
            if (!firstError) firstError = msg;
            // Stop remaining workers on fatal auth / quota errors.
            if (/鉴权|API Key|密钥|配置|余额|401|402|403|503/.test(msg)) {
              ctrl.abort();
              break;
            }
          }
        }
      });

      await Promise.all([...workers, ...formulaWorkers]);

      if (translateCtrl.current !== ctrl) return;
      if (docRef.current) {
        void saveCachedDoc(paper.id, docRef.current);
      }
      if (firstError) {
        setError(firstError);
        setPhase("error");
      } else if (ctrl.signal.aborted) {
        setPhase("paused");
      } else {
        setPhase("ready");
        if (!onlyBlockIds) onTranslationCompleteRef.current?.();
      }
    },
    [paper.id, updateDoc],
  );

  const runExtractionAndTranslate = useCallback(
    async (forceReparse = false, autoTranslate = true) => {
      if (!doc) return;
      extractCtrl.current?.abort();
      translateCtrl.current?.abort();
      const ctrl = new AbortController();
      extractCtrl.current = ctrl;
      setError("");

      try {
        if (forceReparse) {
          await clearCachedDoc(paper.id);
        } else {
          setPhase("loading");
          const cached =
            (docRef.current?.paperId === paper.id ? docRef.current : null) ||
            (await fetchCachedDoc(paper.id, ctrl.signal));
          if (ctrl.signal.aborted) return;
          if (cached && cached.parsedPages >= doc.numPages) {
            const targetPrefs = prefsRef.current;
            const sameTarget =
              cached.language === targetPrefs.lang &&
              cached.academic === targetPrefs.academic;
            const prepared: FullTextDocument = sameTarget
              ? cached
              : {
                  ...cached,
                  language: targetPrefs.lang,
                  academic: targetPrefs.academic,
                  blocks: cached.blocks.map((b) => ({
                    ...b,
                    translation: undefined,
                  })),
                };
            updateDoc(prepared, !sameTarget);
            const remaining = translatableBlocks(prepared.blocks).filter(
              (b) => !b.translation?.trim(),
            );
            if (!remaining.length) {
              setPhase("ready");
              onTranslationCompleteRef.current?.();
            } else if (autoTranslate && sourceRef.current.configured) {
              void runTranslateQueue(prepared, targetPrefs);
            } else {
              setPhase("paused");
              if (!sourceRef.current.configured) {
                setError("请先在设置中配置模型与 API Key，即可开始全文翻译。");
              }
            }
            return;
          }
        }

        setPhase("extracting");
        const targetPrefs = prefsRef.current;
        const useBackendAssets = desktopStore();
        const finalBlocks = await extractPdfToMarkdown({
          doc,
          pid: paper.id,
          pdfUrl: paper.pdfUrl,
          signal: ctrl.signal,
          saveAsset: useBackendAssets
            ? (asset, blob) => uploadAsset(paper.id, asset, blob, ctrl.signal)
            : undefined,
          onPage: ({ parsedPages, totalPages, blocks }) => {
            const snapshot: FullTextDocument = {
              version: 1,
              paperId: paper.id,
              title: paper.title,
              pages: totalPages,
              parsedPages,
              language: targetPrefs.lang,
              academic: targetPrefs.academic,
              model: sourceRef.current.model,
              updatedAt: Date.now(),
              blocks,
            };
            updateDoc(snapshot, false);
          },
        });
        if (ctrl.signal.aborted) return;

        const completed: FullTextDocument = {
          version: 1,
          paperId: paper.id,
          title: paper.title,
          pages: doc.numPages,
          parsedPages: doc.numPages,
          language: targetPrefs.lang,
          academic: targetPrefs.academic,
          model: sourceRef.current.model,
          updatedAt: Date.now(),
          blocks: finalBlocks,
        };
        updateDoc(completed, true);
        void saveCachedDoc(paper.id, completed);

        if (autoTranslate && sourceRef.current.configured) {
          void runTranslateQueue(completed, targetPrefs);
        } else {
          setPhase("paused");
          if (!sourceRef.current.configured) {
            setError("已提取全文内容，配置模型后即可开始翻译。");
          }
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setError(
          e instanceof Error ? e.message : "解析 PDF 结构失败，请重试。",
        );
        setPhase("error");
      }
    },
    [doc, paper.id, paper.pdfUrl, paper.title, runTranslateQueue, updateDoc],
  );

  // Automatically initialize once when active becomes true for this paper.
  useEffect(() => {
    if (!active || !doc) return;
    if (startedForPaper.current === paper.id) return;
    startedForPaper.current = paper.id;
    const timer = setTimeout(() => {
      void runExtractionAndTranslate(false, true);
    }, 0);
    return () => clearTimeout(timer);
  }, [active, doc, paper.id, runExtractionAndTranslate]);

  const pause = useCallback(() => {
    extractCtrl.current?.abort();
    translateCtrl.current?.abort();
    startedForPaper.current = "";
    setStreamingIds([]);
    setPhase("paused");
  }, []);

  const resume = useCallback(() => {
    if (!docRef.current || docRef.current.parsedPages < (doc?.numPages ?? 1)) {
      void runExtractionAndTranslate(false, true);
      return;
    }
    void runTranslateQueue(docRef.current, prefsRef.current);
  }, [doc?.numPages, runExtractionAndTranslate, runTranslateQueue]);

  const retranslateAll = useCallback(
    (overridePrefs?: FullTextPrefs) => {
      const targetPrefs = overridePrefs ?? prefsRef.current;
      if (!docRef.current) {
        void runExtractionAndTranslate(false, true);
        return;
      }
      const cleared: FullTextDocument = {
        ...docRef.current,
        language: targetPrefs.lang,
        academic: targetPrefs.academic,
        updatedAt: Date.now(),
        blocks: docRef.current.blocks.map((b) => ({
          ...b,
          translation: undefined,
        })),
      };
      updateDoc(cleared, true);
      void runTranslateQueue(cleared, targetPrefs);
    },
    [runExtractionAndTranslate, runTranslateQueue, updateDoc],
  );

  const retranslateBlock = useCallback(
    (blockId: string) => {
      if (!docRef.current) return;
      void runTranslateQueue(docRef.current, prefsRef.current, [blockId]);
    },
    [runTranslateQueue],
  );

  const reparse = useCallback(() => {
    void runExtractionAndTranslate(true, true);
  }, [runExtractionAndTranslate]);

  const updatePrefs = useCallback(
    (patch: Partial<FullTextPrefs>) => {
      const next: FullTextPrefs = { ...prefsRef.current, ...patch };
      prefsRef.current = next;
      setPrefsState(next);
      try {
        saveLocal(prefKey, next);
      } catch {
        /* Keep in-memory prefs */
      }
      const needsRetranslate =
        docRef.current &&
        (patch.lang !== undefined || patch.academic !== undefined) &&
        (docRef.current.language !== next.lang ||
          docRef.current.academic !== next.academic);
      if (needsRetranslate) {
        retranslateAll(next);
      }
    },
    [retranslateAll],
  );

  const copyMarkdown = useCallback(
    (mode: MarkdownExportMode) => {
      const current = docRef.current;
      if (!current) return;
      const md = serializeMarkdown(current, mode, "images/");
      navigator.clipboard
        .writeText(md)
        .then(() => notify("已复制 Markdown 到剪贴板"))
        .catch(() => notify("无法写入剪贴板，请尝试导出文件"));
    },
    [notify],
  );

  const exportMarkdown = useCallback(
    async (mode: MarkdownExportMode, format: "zip" | "md" = "zip") => {
      const current = docRef.current;
      if (!current) {
        notify("请等待文档解析完成后再导出");
        return;
      }
      if (desktopStore()) {
        await saveCachedDoc(paper.id, current);
        const url =
          assetBase(paper.id) +
          "/export?mode=" +
          encodeURIComponent(mode) +
          "&format=" +
          encodeURIComponent(format) +
          "&download=true";
        const link = document.createElement("a");
        link.href = url;
        link.download = "";
        link.click();
        notify(
          format === "zip"
            ? "正在导出 Markdown 与图片压缩包…"
            : "正在导出 Markdown 文件…",
        );
        return;
      }

      // Fallback client-side ZIP / Markdown builder for non-desktop preview environments.
      const stem = sanitizeFilename(current.title || paper.id);
      const md = serializeMarkdown(current, mode, "images/");
      const suffix =
        mode === "bilingual"
          ? "bilingual"
          : mode === "original"
            ? "original"
            : "translated";
      if (format === "md") {
        triggerBlobDownload(
          new Blob([md], { type: "text/markdown;charset=utf-8" }),
          `${stem}-${suffix}.md`,
        );
        notify("已导出 Markdown 文件");
        return;
      }
      const encoder = new TextEncoder();
      const entries: { name: string; data: Uint8Array }[] = [
        { name: `${stem}.md`, data: encoder.encode(md) },
      ];
      const seen = new Set<string>();
      for (const b of current.blocks) {
        if (b.kind === "formula" && b.formulaLatex?.trim()) continue;
        if (!b.image?.asset || !b.image.url || seen.has(b.image.asset))
          continue;
        seen.add(b.image.asset);
        let bytes: Uint8Array | null = null;
        if (b.image.url.startsWith("data:")) {
          bytes = dataUrlToBytes(b.image.url);
        } else {
          try {
            const resp = await fetch(b.image.url);
            if (resp.ok) bytes = new Uint8Array(await resp.arrayBuffer());
          } catch {
            /* skip missing asset */
          }
        }
        if (bytes) {
          entries.push({ name: `images/${b.image.asset}`, data: bytes });
        }
      }
      const zipBytes = buildZip(entries);
      const buffer = new ArrayBuffer(zipBytes.byteLength);
      new Uint8Array(buffer).set(zipBytes);
      triggerBlobDownload(
        new Blob([buffer], { type: "application/zip" }),
        `${stem}-${suffix}.zip`,
      );
      notify("已导出 Markdown 与图片压缩包");
    },
    [notify, paper.id],
  );

  const activeDoc = ftDoc?.paperId === paper.id ? ftDoc : null;
  const translatable = activeDoc ? translatableBlocks(activeDoc.blocks) : [];
  const translatedCount = translatable.filter(
    (b) => !!b.translation?.trim(),
  ).length;
  const totalPages = doc?.numPages ?? paper.pages ?? 0;
  const isComplete =
    !!activeDoc &&
    totalPages > 0 &&
    activeDoc.parsedPages >= totalPages &&
    phase === "ready" &&
    (translatable.length === 0 || translatedCount >= translatable.length);

  return {
    document: activeDoc,
    phase: activeDoc
      ? phase
      : phase === "loading" || phase === "extracting" || phase === "error"
        ? phase
        : "idle",
    error: activeDoc || phase === "error" ? error : "",
    prefs,
    streamingIds: activeDoc ? streamingIds : [],
    isComplete,
    cacheChecked: cacheCheckedFor === paper.id,
    progress: {
      parsedPages: activeDoc?.parsedPages ?? 0,
      totalPages,
      translatedCount,
      totalTranslatable: translatable.length,
    },
    updatePrefs,
    pause,
    resume,
    reparse,
    retranslateAll,
    retranslateBlock,
    copyMarkdown,
    exportMarkdown,
  };
}
