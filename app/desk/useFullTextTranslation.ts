"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { readLocal, saveLocal, type Paper, type Source } from "./data";
import {
  serializeMarkdown,
  translatableBlocks,
  type MarkdownExportMode,
} from "./pdfMarkdown";
import { desktopStore } from "./workspace";
import { buildZip, sanitizeFilename, triggerBlobDownload } from "./zipExport";
import {
  cancelFullTextTranslation,
  getFullTextSnapshot,
  preloadFullTextCache,
  reparseFullText,
  retranslateFullTextAll,
  retranslateFullTextBlock,
  saveFullTextDocNow,
  setFullTextDesiredView,
  startFullTextTranslation,
  subscribeFullText,
  type FullTextPhase,
  type FullTextPrefs,
  type FullTextViewMode,
} from "./fullTextManager";

export type { FullTextPhase, FullTextPrefs, FullTextViewMode };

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

export function useFullTextTranslation({
  doc,
  paper,
  currentPage,
  source,
  notify,
  onCacheComplete,
  onTranslationComplete,
}: {
  doc: PDFDocumentProxy | null;
  paper: Paper;
  currentPage: number;
  source: Source;
  notify: (msg: string) => void;
  onCacheComplete?: () => void;
  onTranslationComplete?: (view: FullTextViewMode) => void;
}) {
  const [prefs, setPrefsState] = useState<FullTextPrefs>(loadPrefs);

  const subscribe = useCallback(
    (listener: () => void) => subscribeFullText(paper.id, listener),
    [paper.id],
  );
  const getSnap = useCallback(() => getFullTextSnapshot(paper.id), [paper.id]);
  const snapshot = useSyncExternalStore(subscribe, getSnap, getSnap);

  const pageRef = useRef(currentPage);
  const sourceRef = useRef(source);
  const prefsRef = useRef(prefs);
  const docPagesRef = useRef(doc?.numPages ?? paper.pages ?? 0);
  const onCacheCompleteRef = useRef(onCacheComplete);
  const onTranslationCompleteRef = useRef(onTranslationComplete);
  const lastCompletionSeq = useRef(snapshot.completionSeq);
  const lastCacheReadySeq = useRef(snapshot.cacheReadySeq);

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
    docPagesRef.current = doc?.numPages ?? paper.pages ?? 0;
  }, [doc?.numPages, paper.pages]);

  useEffect(() => {
    onCacheCompleteRef.current = onCacheComplete;
    onTranslationCompleteRef.current = onTranslationComplete;
  }, [onCacheComplete, onTranslationComplete]);

  // Reset sequence trackers whenever paper.id changes (in case Reader is reused).
  useEffect(() => {
    const snap = getFullTextSnapshot(paper.id);
    lastCompletionSeq.current = snap.completionSeq;
    lastCacheReadySeq.current = snap.cacheReadySeq;
  }, [paper.id]);

  // Fire completion callback when a live translation job finishes while mounted.
  useEffect(() => {
    if (snapshot.completionSeq > lastCompletionSeq.current) {
      lastCompletionSeq.current = snapshot.completionSeq;
      onTranslationCompleteRef.current?.(snapshot.desiredView);
    }
  }, [snapshot.completionSeq, snapshot.desiredView]);

  // Fire cache-ready callback when silent preload discovers an already-completed cache.
  useEffect(() => {
    if (snapshot.cacheReadySeq > lastCacheReadySeq.current) {
      lastCacheReadySeq.current = snapshot.cacheReadySeq;
      onCacheCompleteRef.current?.();
    }
  }, [snapshot.cacheReadySeq]);

  // Silently preload an already-completed local cache when the PDF opens so
  // switching into Split / Bilingual view is instant with zero loading flash.
  // Never disturbs an already-running background translation job for this paper.
  useEffect(() => {
    if (!doc) return;
    void preloadFullTextCache(paper, doc.numPages, prefsRef.current);
  }, [doc, paper]);

  const start = useCallback(
    (targetView: FullTextViewMode = "split") => {
      startFullTextTranslation({
        paper,
        totalPages: Math.max(1, docPagesRef.current || paper.pages || 1),
        priorityPage: pageRef.current,
        prefs: prefsRef.current,
        source: sourceRef.current,
        targetView,
      });
    },
    [paper],
  );

  const setDesiredView = useCallback(
    (view: FullTextViewMode) => {
      setFullTextDesiredView(paper.id, view);
    },
    [paper.id],
  );

  const pause = useCallback(() => {
    cancelFullTextTranslation(paper.id);
  }, [paper.id]);

  const resume = useCallback(() => {
    const snap = getFullTextSnapshot(paper.id);
    startFullTextTranslation({
      paper,
      totalPages: Math.max(1, docPagesRef.current || paper.pages || 1),
      priorityPage: pageRef.current,
      prefs: prefsRef.current,
      source: sourceRef.current,
      targetView: snap.desiredView !== "pdf" ? snap.desiredView : "split",
    });
  }, [paper]);

  const retranslateAll = useCallback(
    (overridePrefs?: FullTextPrefs) => {
      const targetPrefs = overridePrefs ?? prefsRef.current;
      retranslateFullTextAll({
        paper,
        totalPages: Math.max(1, docPagesRef.current || paper.pages || 1),
        priorityPage: pageRef.current,
        prefs: targetPrefs,
        source: sourceRef.current,
      });
    },
    [paper],
  );

  const retranslateBlock = useCallback(
    (blockId: string) => {
      retranslateFullTextBlock({
        paperId: paper.id,
        blockId,
        prefs: prefsRef.current,
        source: sourceRef.current,
      });
    },
    [paper.id],
  );

  const reparse = useCallback(() => {
    reparseFullText({
      paper,
      totalPages: Math.max(1, docPagesRef.current || paper.pages || 1),
      priorityPage: pageRef.current,
      prefs: prefsRef.current,
      source: sourceRef.current,
    });
  }, [paper]);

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
      const curDoc = getFullTextSnapshot(paper.id).document;
      const needsRetranslate =
        curDoc &&
        (patch.lang !== undefined || patch.academic !== undefined) &&
        (curDoc.language !== next.lang || curDoc.academic !== next.academic);
      if (needsRetranslate) {
        retranslateAll(next);
      }
    },
    [paper.id, retranslateAll],
  );

  const copyMarkdown = useCallback(
    (mode: MarkdownExportMode) => {
      const current = getFullTextSnapshot(paper.id).document;
      if (!current) return;
      const md = serializeMarkdown(current, mode, "images/");
      navigator.clipboard
        .writeText(md)
        .then(() => notify("已复制 Markdown 到剪贴板"))
        .catch(() => notify("无法写入剪贴板，请尝试导出文件"));
    },
    [notify, paper.id],
  );

  const exportMarkdown = useCallback(
    async (mode: MarkdownExportMode, format: "zip" | "md" = "zip") => {
      const current = getFullTextSnapshot(paper.id).document;
      if (!current) {
        notify("请等待文档解析完成后再导出");
        return;
      }
      if (desktopStore()) {
        await saveFullTextDocNow(paper.id);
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

  const activeDoc =
    snapshot.document?.paperId === paper.id ? snapshot.document : null;
  const translatable = activeDoc ? translatableBlocks(activeDoc.blocks) : [];
  const translatedCount = translatable.filter(
    (b) => !!b.translation?.trim(),
  ).length;
  const totalPages = doc?.numPages ?? activeDoc?.pages ?? paper.pages ?? 0;
  const isComplete =
    !!activeDoc &&
    totalPages > 0 &&
    activeDoc.parsedPages >= totalPages &&
    snapshot.phase === "ready" &&
    (translatable.length === 0 || translatedCount >= translatable.length);

  return {
    document: activeDoc,
    phase: snapshot.phase,
    error: snapshot.error,
    desiredView: snapshot.desiredView,
    prefs,
    streamingIds: activeDoc ? snapshot.streamingIds : [],
    isComplete,
    cacheChecked: snapshot.cacheChecked,
    progress: {
      parsedPages: activeDoc?.parsedPages ?? 0,
      totalPages,
      translatedCount,
      totalTranslatable: translatable.length,
      formulaDone: snapshot.formulaDone,
      formulaTotal: snapshot.formulaTotal,
    },
    start,
    setDesiredView,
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
