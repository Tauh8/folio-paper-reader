"use client";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  Check,
  ChevronDown,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Link2,
  Link2Off,
  LoaderCircle,
  LocateFixed,
  MessagesSquare,
  Minus,
  Pause,
  PanelLeft,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
  ZoomIn,
} from "lucide-react";
import Markdown from "./Markdown";
import Popover from "./Popover";
import type { Source } from "./data";
import type {
  FullTextDocument,
  MarkdownBlock,
  MarkdownExportMode,
} from "./pdfMarkdown";
import type { FullTextPhase, FullTextPrefs } from "./useFullTextTranslation";

import {
  renderKatexHtml,
  splitTokensWithHighlight,
  type InlineToken,
} from "./inlineRich";
import {
  buildMarkdownTargetIndex,
  tokenizeCrossReferences,
  type BlockLink,
  type MarkdownLinkTarget,
  type MarkdownTargetIndex,
} from "./markdownLinks";
import { formatUrlHint, openExternalUrl } from "./openExternal";
import type { PdfScrollProgress } from "./PdfPage";
import {
  buildScrollKnots,
  pdfPosToReflowTop,
  reflowTopToPdfPos,
} from "./scrollSync";
import {
  alignMarkdownSelectionToBlock,
  alignPdfSelectionToBlocks,
  type SentenceAlignment,
} from "./sentenceAlign";

export type ReadViewMode = "pdf" | "split" | "bilingual";

export type PdfSelectionHint = {
  text: string;
  page: number;
  y?: number;
  seq: number;
};

export type ReflowNavigation = {
  goPage: (page: number, smooth?: boolean) => void;
  goTarget?: (target: MarkdownLinkTarget, smooth?: boolean) => void;
  currentScrollTop?: () => number;
  restoreScrollTop?: (top: number) => void;
  syncFromPdf: (pos: PdfScrollProgress) => void;
  holdSync: (ms?: number) => void;
};

type Props = {
  viewMode: "split" | "bilingual";
  onChangeView: (mode: ReadViewMode) => void;
  outlineOpen?: boolean;
  onToggleOutline?: () => void;
  document: FullTextDocument | null;
  phase: FullTextPhase;
  error: string;
  prefs: FullTextPrefs;
  streamingIds: string[];
  progress: {
    parsedPages: number;
    totalPages: number;
    translatedCount: number;
    totalTranslatable: number;
  };
  currentPage: number;
  pdfSelection?: PdfSelectionHint | null;
  source: Source;
  navRef: RefObject<ReflowNavigation | null>;
  canGoBack?: boolean;
  canGoForward?: boolean;
  backLabel?: string;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onJumpTarget?: (target: MarkdownLinkTarget) => void;
  onJumpPdf: (page: number, fraction?: number) => void;
  onSyncPdfScroll?: (page: number, fraction: number) => void;
  onLocatePdf?: (page: number, quote: string, fraction?: number) => void;
  onActivePage?: (page: number) => void;
  onAskBlock: (block: MarkdownBlock) => void;
  onCopyBlock: (text: string) => void;
  onSettings: () => void;
  onUpdatePrefs: (patch: Partial<FullTextPrefs>) => void;
  onPause: () => void;
  onResume: () => void;
  onReparse: () => void;
  onRetranslateAll: () => void;
  onRetranslateBlock: (id: string) => void;
  onCopyMarkdown: (mode: MarkdownExportMode) => void;
  onExportMarkdown: (mode: MarkdownExportMode, format?: "zip" | "md") => void;
};

const languages = ["简体中文", "繁體中文", "English", "日本語"];

type ReflowLinkCtxValue = {
  index?: MarkdownTargetIndex;
  onJumpTarget: (target: MarkdownLinkTarget) => void;
};

const ReflowLinkCtx = createContext<ReflowLinkCtxValue>({
  onJumpTarget: () => {},
});

const captionLeadRe =
  /^((?:Fig(?:ure)?\.?|Table|Tab\.?|Chart|图|表)\s*[\dIVX]+(?:\.[A-Za-z0-9]+)?\s*[.:：\-–—]?)/i;

function renderPlainCitations(
  text: string,
  keyPrefix: string,
  linkCtx: ReflowLinkCtxValue,
  blockLinks?: BlockLink[],
  accentCaptionLead = false,
  selfBlockId?: string,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let work = text;
  let key = 0;
  if (accentCaptionLead) {
    const lead = captionLeadRe.exec(work);
    if (lead) {
      parts.push(
        <span key={`${keyPrefix}-lead`} className="rf-caption-lead">
          {lead[1]}
        </span>,
      );
      work = work.slice(lead[1].length);
    }
  }
  const segments = tokenizeCrossReferences(work, linkCtx.index, blockLinks);
  for (const seg of segments) {
    if (seg.kind === "text") {
      parts.push(seg.value);
      continue;
    }
    if (
      seg.target &&
      (!selfBlockId ||
        !seg.target.blockId ||
        seg.target.blockId !== selfBlockId)
    ) {
      const target = seg.target;
      const tip = target.preview
        ? `跳转至 ${target.label} · ${target.preview}`
        : `跳转至 ${target.label}`;
      parts.push(
        <button
          key={`${keyPrefix}-c${key++}`}
          type="button"
          className="rf-cite rf-cite-link"
          data-jump-page={target.page}
          data-jump-block={target.blockId || undefined}
          title={tip}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
              return;
            }
            linkCtx.onJumpTarget(target);
          }}
        >
          {seg.value}
        </button>,
      );
    } else {
      parts.push(
        <span key={`${keyPrefix}-c${key++}`} className="rf-cite">
          {seg.value}
        </span>,
      );
    }
  }
  return parts;
}

function renderInlineTokens(
  tokens: InlineToken[],
  keyPrefix: string,
  linkCtx: ReflowLinkCtxValue,
  blockLinks?: BlockLink[],
  accentCaptionLead = false,
  selfBlockId?: string,
): ReactNode[] {
  return tokens.map((tok, idx) => {
    const k = `${keyPrefix}-${idx}`;
    if (tok.kind === "inline-math" || tok.kind === "display-math") {
      const display = tok.kind === "display-math";
      return (
        <span
          key={k}
          className={display ? "rf-display-math" : "rf-inline-math"}
          dangerouslySetInnerHTML={{
            __html: renderKatexHtml(tok.value, display),
          }}
        />
      );
    }
    if (tok.kind === "link") {
      if (tok.internal) {
        const dest = tok.internal;
        return (
          <a
            key={k}
            href={tok.href}
            className="rf-link is-internal"
            data-jump-page={dest.page}
            title={`跳转到第 ${dest.page} 页`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const sel = window.getSelection();
              if (
                sel &&
                !sel.isCollapsed &&
                sel.toString().trim().length >= 2
              ) {
                return;
              }
              linkCtx.onJumpTarget({
                page: dest.page,
                y: dest.y,
                label: tok.label,
              });
            }}
          >
            {tok.label}
          </a>
        );
      }
      return (
        <a
          key={k}
          href={tok.href}
          target="_blank"
          rel="noopener noreferrer"
          className="rf-link is-external"
          title={`打开外部链接 · ${formatUrlHint(tok.href)}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
              return;
            }
            openExternalUrl(tok.href);
          }}
        >
          <span>{tok.label}</span>
          <ExternalLink size={11} className="rf-link-icon" aria-hidden="true" />
        </a>
      );
    }
    if (tok.kind === "code") {
      return (
        <code key={k} className="rf-inline-code">
          {tok.value}
        </code>
      );
    }
    if (tok.kind === "bold") {
      const inner = splitTokensWithHighlight(tok.value, null).before;
      return (
        <strong key={k}>
          {renderInlineTokens(
            inner,
            k,
            linkCtx,
            blockLinks,
            false,
            selfBlockId,
          )}
        </strong>
      );
    }
    return (
      <span key={k}>
        {renderPlainCitations(
          tok.value,
          k,
          linkCtx,
          blockLinks,
          accentCaptionLead && idx === 0,
          selfBlockId,
        )}
      </span>
    );
  });
}

const RichParagraph = memo(function RichParagraph({
  text,
  pending = false,
  highlightRange,
  highlightTone = "trans",
  highlightSource,
  focusAnchor = false,
  accentCaptionLead = false,
  blockLinks,
  selfBlockId,
}: {
  text: string;
  pending?: boolean;
  highlightRange?: [number, number] | null;
  highlightTone?: "orig" | "trans";
  highlightSource?: "pdf" | "markdown";
  focusAnchor?: boolean;
  accentCaptionLead?: boolean;
  blockLinks?: BlockLink[];
  selfBlockId?: string;
}) {
  const linkCtx = useContext(ReflowLinkCtx);
  const hasRange =
    !!highlightRange &&
    highlightRange[1] > highlightRange[0] &&
    highlightRange[0] >= 0 &&
    highlightRange[1] <= text.length;

  // Render inline KaTeX, links, bold, code, and citations directly so selecting/highlighting
  // a sentence NEVER strips math or hyperlinks. Only delegate multi-line block Markdown
  // (lists, tables, fenced code) when not actively highlighting.
  const hasBlockMarkdown =
    !hasRange && /(?:^|\n)(?:```|~~~|\s*[-*+]\s|\s*\d+\.\s|\|.*\|)/.test(text);
  if (hasBlockMarkdown) {
    return (
      <Markdown
        text={text}
        pending={pending}
        onJumpDest={(page, y) =>
          linkCtx.onJumpTarget({ page, y, label: `第 ${page} 页` })
        }
      />
    );
  }

  const { before, hit, after } = splitTokensWithHighlight(
    text,
    hasRange ? highlightRange : null,
  );

  if (!hit.length) {
    return (
      <>
        {renderInlineTokens(
          before,
          "p",
          linkCtx,
          blockLinks,
          accentCaptionLead,
          selfBlockId,
        )}
      </>
    );
  }

  return (
    <>
      {before.length > 0 &&
        renderInlineTokens(
          before,
          "b",
          linkCtx,
          blockLinks,
          accentCaptionLead,
          selfBlockId,
        )}
      <mark
        className={`rf-align-hit is-${highlightTone}`}
        data-align-focus={focusAnchor ? "true" : undefined}
        data-align-source={highlightSource}
      >
        {renderInlineTokens(
          hit,
          "h",
          linkCtx,
          blockLinks,
          accentCaptionLead && before.length === 0,
          selfBlockId,
        )}
      </mark>
      {after.length > 0 &&
        renderInlineTokens(after, "a", linkCtx, blockLinks, false, selfBlockId)}
    </>
  );
});

type SelectionRangeInfo = {
  rawRange: [number, number];
  renderedRange: [number, number];
  renderedTotal: number;
  startInside: boolean;
  endInside: boolean;
};

function selectionRangeInContainer(
  container: HTMLElement,
  range: Range,
  rawLength: number,
): SelectionRangeInfo | null {
  try {
    const startInside = container.contains(range.startContainer);
    const endInside = container.contains(range.endContainer);
    if (!startInside && !endInside && !range.intersectsNode(container)) {
      return null;
    }
    const totalRendered = (container.textContent || "").length;
    if (totalRendered === 0) return null;

    let renderedStart = 0;
    if (startInside) {
      const pre = document.createRange();
      pre.selectNodeContents(container);
      pre.setEnd(range.startContainer, range.startOffset);
      renderedStart = pre.toString().length;
    }

    let renderedEnd = totalRendered;
    if (endInside) {
      const upto = document.createRange();
      upto.selectNodeContents(container);
      upto.setEnd(range.endContainer, range.endOffset);
      renderedEnd = upto.toString().length;
    }

    if (renderedEnd <= renderedStart) return null;

    let rawStart = renderedStart;
    let rawEnd = renderedEnd;
    if (rawLength > 0 && Math.abs(totalRendered - rawLength) > 3) {
      rawStart = Math.round((renderedStart / totalRendered) * rawLength);
      rawEnd = Math.round((renderedEnd / totalRendered) * rawLength);
    }
    rawStart = Math.max(0, Math.min(rawLength, rawStart));
    rawEnd = Math.max(rawStart, Math.min(rawLength, rawEnd));

    return {
      rawRange: [rawStart, rawEnd],
      renderedRange: [renderedStart, renderedEnd],
      renderedTotal: totalRendered,
      startInside,
      endInside,
    };
  } catch {
    return null;
  }
}

function resolveTextOffset(
  container: HTMLElement,
  targetOffset: number,
  preferNextAtBoundary: boolean,
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  let lastNode: Text | null = null;
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    const len = cur.data.length;
    const hit = preferNextAtBoundary
      ? targetOffset < consumed + len
      : targetOffset <= consumed + len;
    if (hit) {
      return { node: cur, offset: Math.max(0, targetOffset - consumed) };
    }
    consumed += len;
    lastNode = cur;
    cur = walker.nextNode() as Text | null;
  }
  return lastNode ? { node: lastNode, offset: lastNode.data.length } : null;
}

function restoreRenderedSelection(
  container: HTMLElement,
  startOffset: number,
  endOffset: number,
  prevTotal: number,
  externalStart?: { node: Node; offset: number } | null,
  externalEnd?: { node: Node; offset: number } | null,
): void {
  const sel = window.getSelection();
  if (!sel) return;
  const total = (container.textContent || "").length;
  if (total === 0) return;

  let clampedStart = Math.max(0, Math.min(total, startOffset));
  let clampedEnd = Math.max(clampedStart, Math.min(total, endOffset));
  if (prevTotal > 0 && Math.abs(total - prevTotal) > 4) {
    clampedStart = Math.max(
      0,
      Math.min(total, Math.round((startOffset / prevTotal) * total)),
    );
    clampedEnd = Math.max(
      clampedStart,
      Math.min(total, Math.round((endOffset / prevTotal) * total)),
    );
  }
  if (clampedEnd <= clampedStart && !externalStart && !externalEnd) return;

  const startPos =
    externalStart && externalStart.node.isConnected
      ? externalStart
      : resolveTextOffset(container, clampedStart, true);
  const endPos =
    externalEnd && externalEnd.node.isConnected
      ? externalEnd
      : resolveTextOffset(container, clampedEnd, false);
  if (!startPos || !endPos) return;

  try {
    const r = document.createRange();
    r.setStart(startPos.node, startPos.offset);
    r.setEnd(endPos.node, endPos.offset);
    if (r.collapsed) return;
    sel.removeAllRanges();
    sel.addRange(r);
  } catch {
    /* ignore transient DOM boundary errors */
  }
}

function isInteractiveSelectionTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest("button, a, input, select, .rf-block-actions")
  );
}

type RenderItem =
  | {
      type: "figure-group";
      id: string;
      page: number;
      y: number;
      visual: MarkdownBlock;
      caption?: MarkdownBlock;
      captionAbove: boolean;
    }
  | {
      type: "single";
      block: MarkdownBlock;
    };

function buildRenderItems(blocks: MarkdownBlock[]): RenderItem[] {
  const items: RenderItem[] = [];
  const consumed = new Set<string>();
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const captionByTarget = new Map<string, MarkdownBlock>();
  for (const b of blocks) {
    if (
      b.kind === "caption" &&
      b.captionFor &&
      !captionByTarget.has(b.captionFor)
    ) {
      captionByTarget.set(b.captionFor, b);
    }
  }

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (consumed.has(b.id) || b.omitted) continue;

    // Formula with verified LaTeX renders directly as a display formula block
    if (b.kind === "formula" && b.formulaLatex) {
      consumed.add(b.id);
      items.push({ type: "single", block: b });
      continue;
    }

    // Pair visual with its bound caption (even if another block intervened)
    if (
      (b.kind === "figure" || b.kind === "table" || b.kind === "formula") &&
      b.image?.url
    ) {
      const boundCap = captionByTarget.get(b.id);
      if (boundCap && !consumed.has(boundCap.id)) {
        consumed.add(b.id);
        consumed.add(boundCap.id);
        items.push({
          type: "figure-group",
          id: b.id,
          page: b.page,
          y: Math.min(b.y, boundCap.y),
          visual: b,
          caption: boundCap,
          captionAbove: b.kind === "table" || boundCap.y < b.y,
        });
        continue;
      }
      consumed.add(b.id);
      items.push({
        type: "figure-group",
        id: b.id,
        page: b.page,
        y: b.y,
        visual: b,
        captionAbove: false,
      });
      continue;
    }

    // Pair caption preceding its visual (e.g. Table caption above table)
    if (b.kind === "caption" && b.captionFor) {
      const target = byId.get(b.captionFor);
      if (target && target.image?.url && !consumed.has(target.id)) {
        consumed.add(b.id);
        consumed.add(target.id);
        items.push({
          type: "figure-group",
          id: target.id,
          page: target.page,
          y: Math.min(b.y, target.y),
          visual: target,
          caption: b,
          captionAbove: target.kind === "table" || b.y <= target.y,
        });
        continue;
      }
    }

    consumed.add(b.id);
    items.push({ type: "single", block: b });
  }
  return items;
}

const BlockActions = memo(function BlockActions({
  block,
  displayMode,
  streaming,
  onJumpPdf,
  onRetranslate,
  onCopy,
  onAsk,
}: {
  block: MarkdownBlock;
  displayMode: MarkdownExportMode;
  streaming: boolean;
  onJumpPdf: (page: number, fraction?: number) => void;
  onRetranslate: (id: string) => void;
  onCopy: (text: string) => void;
  onAsk: (block: MarkdownBlock) => void;
}) {
  const canTranslate = !block.skipTranslate;
  const copyPayload =
    displayMode === "original"
      ? block.text
      : displayMode === "bilingual" && block.translation
        ? `${block.text}\n\n${block.translation}`
        : block.translation || block.text;

  return (
    <div className="rf-block-actions" aria-label="段落操作">
      <button
        type="button"
        aria-label={`定位到第 ${block.page} 页原文`}
        title={`定位到 PDF 第 ${block.page} 页`}
        onClick={() => onJumpPdf(block.page, block.y)}
      >
        <LocateFixed size={13} />
      </button>
      {canTranslate && (
        <button
          type="button"
          aria-label="重新翻译该段"
          title="重新翻译该段"
          disabled={streaming}
          onClick={() => onRetranslate(block.id)}
        >
          <RefreshCw size={13} className={streaming ? "spin" : undefined} />
        </button>
      )}
      <button
        type="button"
        aria-label="复制内容"
        title="复制内容"
        onClick={() => onCopy(copyPayload)}
      >
        <Copy size={13} />
      </button>
      <button
        type="button"
        aria-label="引用该段向 AI 助手提问"
        title="引用该段向 AI 助手提问"
        onClick={() => onAsk(block)}
      >
        <MessagesSquare size={13} />
      </button>
    </div>
  );
});

const CaptionContent = memo(function CaptionContent({
  caption,
  displayMode,
  streaming,
  alignment,
  onJumpPdf,
  onRetranslate,
  onCopy,
  onAsk,
}: {
  caption: MarkdownBlock;
  displayMode: MarkdownExportMode;
  streaming: boolean;
  alignment?: SentenceAlignment | null;
  onJumpPdf: (page: number, fraction?: number) => void;
  onRetranslate: (id: string) => void;
  onCopy: (text: string) => void;
  onAsk: (block: MarkdownBlock) => void;
}) {
  const showOrig =
    displayMode === "original" ||
    displayMode === "bilingual" ||
    !caption.translation;
  const showTrans = displayMode !== "original" && !!caption.translation;
  const aligned = alignment?.blockId === caption.id ? alignment : null;

  return (
    <figcaption
      className={
        "rf-caption" +
        (streaming ? " is-streaming" : "") +
        (aligned ? " is-aligned" : "")
      }
      data-block-id={caption.id}
      data-page={caption.page}
    >
      {showOrig && (
        <p
          className="rf-caption-orig"
          data-align-block={caption.id}
          data-align-role="orig"
        >
          <RichParagraph
            text={caption.text}
            highlightRange={aligned?.origRange}
            highlightTone="orig"
            highlightSource={aligned?.source}
            focusAnchor={!!aligned && !showTrans}
            accentCaptionLead
            blockLinks={caption.links}
            selfBlockId={caption.captionFor || caption.id}
          />
        </p>
      )}
      {showTrans && (
        <p
          className="rf-caption-trans"
          data-align-block={caption.id}
          data-align-role="trans"
        >
          {caption.translation ? (
            <RichParagraph
              text={caption.translation}
              pending={streaming}
              highlightRange={aligned?.transRange}
              highlightTone="trans"
              highlightSource={aligned?.source}
              focusAnchor={!!aligned}
              accentCaptionLead
              blockLinks={caption.links}
              selfBlockId={caption.captionFor || caption.id}
            />
          ) : (
            <span className="rf-shimmer">正在翻译图注…</span>
          )}
        </p>
      )}
      <BlockActions
        block={caption}
        displayMode={displayMode}
        streaming={streaming}
        onJumpPdf={onJumpPdf}
        onRetranslate={onRetranslate}
        onCopy={onCopy}
        onAsk={onAsk}
      />
    </figcaption>
  );
});

const ReflowItemCard = memo(function ReflowItemCard({
  item,
  displayMode,
  isStreaming,
  isCaptionStreaming,
  alignment,
  onJumpPdf,
  onRetranslate,
  onCopy,
  onAsk,
  onZoomImage,
}: {
  item: RenderItem;
  displayMode: MarkdownExportMode;
  isStreaming: boolean;
  isCaptionStreaming: boolean;
  alignment?: SentenceAlignment | null;
  onJumpPdf: (page: number, fraction?: number) => void;
  onRetranslate: (id: string) => void;
  onCopy: (text: string) => void;
  onAsk: (block: MarkdownBlock) => void;
  onZoomImage: (src: string, alt: string) => void;
}) {
  if (item.type === "figure-group") {
    const { visual, caption, captionAbove } = item;
    const isFormula = visual.kind === "formula";
    return (
      <figure
        className={
          "rf-figure" +
          (isFormula ? " is-formula" : "") +
          (visual.kind === "table" ? " is-table" : "")
        }
        data-page={visual.page}
        data-block-id={visual.id}
      >
        {captionAbove && caption && (
          <CaptionContent
            caption={caption}
            displayMode={displayMode}
            streaming={isCaptionStreaming}
            alignment={alignment}
            onJumpPdf={onJumpPdf}
            onRetranslate={onRetranslate}
            onCopy={onCopy}
            onAsk={onAsk}
          />
        )}
        {visual.image?.url && (
          <div className="rf-figure-media">
            <button
              type="button"
              className="rf-figure-zoom"
              title="点击放大查看图表"
              onClick={() =>
                onZoomImage(
                  visual.image!.url!,
                  caption?.translation || caption?.text || visual.text,
                )
              }
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={visual.image.url}
                alt={caption?.text || visual.text}
                loading="lazy"
              />
              <span className="rf-zoom-badge" aria-hidden="true">
                <ZoomIn size={13} />
              </span>
            </button>
          </div>
        )}
        {!captionAbove && caption && (
          <CaptionContent
            caption={caption}
            displayMode={displayMode}
            streaming={isCaptionStreaming}
            alignment={alignment}
            onJumpPdf={onJumpPdf}
            onRetranslate={onRetranslate}
            onCopy={onCopy}
            onAsk={onAsk}
          />
        )}
      </figure>
    );
  }

  const block = item.block;
  if (block.kind === "formula" && block.formulaLatex) {
    return (
      <div
        className="rf-block rf-formula-block"
        data-page={block.page}
        data-block-id={block.id}
      >
        <div
          className="rf-formula-katex"
          dangerouslySetInnerHTML={{
            __html: renderKatexHtml(block.formulaLatex, true),
          }}
        />
        <BlockActions
          block={{
            ...block,
            text: `$$\n${block.formulaLatex}\n$$`,
          }}
          displayMode="original"
          streaming={false}
          onJumpPdf={onJumpPdf}
          onRetranslate={onRetranslate}
          onCopy={onCopy}
          onAsk={onAsk}
        />
      </div>
    );
  }

  if (block.kind === "meta") {
    return (
      <div
        className="rf-block rf-meta"
        data-page={block.page}
        data-block-id={block.id}
      >
        {block.text.split("\n").map((line, i) => (
          <div key={i}>
            <RichParagraph text={line} blockLinks={block.links} />
          </div>
        ))}
      </div>
    );
  }

  if (block.kind === "reference") {
    return (
      <div
        className="rf-block rf-reference"
        data-page={block.page}
        data-block-id={block.id}
      >
        <p
          className="rf-ref-text"
          data-align-block={block.id}
          data-align-role="orig"
        >
          <RichParagraph
            text={block.text}
            blockLinks={block.links}
            selfBlockId={block.id}
          />
        </p>
        <BlockActions
          block={block}
          displayMode="original"
          streaming={false}
          onJumpPdf={onJumpPdf}
          onRetranslate={onRetranslate}
          onCopy={onCopy}
          onAsk={onAsk}
        />
      </div>
    );
  }

  const showOrig =
    displayMode === "original" ||
    displayMode === "bilingual" ||
    !block.translation;
  const showTrans = displayMode !== "original" && !!block.translation;

  if (block.kind === "title") {
    return (
      <header
        className={"rf-block rf-title" + (isStreaming ? " is-streaming" : "")}
        data-page={block.page}
        data-block-id={block.id}
      >
        {showOrig && (
          <h1
            className="rf-orig-heading"
            data-align-block={block.id}
            data-align-role="orig"
          >
            {block.text}
          </h1>
        )}
        {showTrans && (
          <h1
            className="rf-trans-heading"
            data-align-block={block.id}
            data-align-role="trans"
          >
            {block.translation || (
              <span className="rf-shimmer">正在翻译标题…</span>
            )}
          </h1>
        )}
      </header>
    );
  }

  if (block.kind === "heading") {
    const level = Math.min(3, Math.max(2, block.level ?? 2));
    return (
      <div
        className={
          `rf-block rf-heading rf-h${level}` +
          (isStreaming ? " is-streaming" : "")
        }
        data-page={block.page}
        data-block-id={block.id}
      >
        {showOrig && (
          <div
            className="rf-orig-heading"
            data-align-block={block.id}
            data-align-role="orig"
          >
            {block.text}
          </div>
        )}
        {showTrans && (
          <div
            className="rf-trans-heading"
            data-align-block={block.id}
            data-align-role="trans"
          >
            {block.translation || (
              <span className="rf-shimmer">正在翻译标题…</span>
            )}
          </div>
        )}
      </div>
    );
  }

  if (block.kind === "caption") {
    return (
      <figure
        className="rf-figure rf-orphan-caption"
        data-page={block.page}
        data-block-id={block.id}
      >
        <CaptionContent
          caption={block}
          displayMode={displayMode}
          streaming={isStreaming}
          alignment={alignment}
          onJumpPdf={onJumpPdf}
          onRetranslate={onRetranslate}
          onCopy={onCopy}
          onAsk={onAsk}
        />
      </figure>
    );
  }

  const aligned = alignment?.blockId === block.id ? alignment : null;

  if (block.kind === "footnote") {
    return (
      <aside
        className={
          "rf-block rf-footnote" +
          (isStreaming ? " is-streaming" : "") +
          (aligned ? " is-aligned" : "")
        }
        data-page={block.page}
        data-block-id={block.id}
      >
        {showOrig && (
          <p
            className="rf-orig"
            data-align-block={block.id}
            data-align-role="orig"
          >
            <RichParagraph
              text={block.text}
              highlightRange={aligned?.origRange}
              highlightTone="orig"
              highlightSource={aligned?.source}
              focusAnchor={!!aligned && !showTrans}
              blockLinks={block.links}
              selfBlockId={block.id}
            />
          </p>
        )}
        {showTrans && (
          <p
            className="rf-trans"
            data-align-block={block.id}
            data-align-role="trans"
          >
            {block.translation ? (
              <RichParagraph
                text={block.translation}
                pending={isStreaming}
                highlightRange={aligned?.transRange}
                highlightTone="trans"
                highlightSource={aligned?.source}
                focusAnchor={!!aligned}
                blockLinks={block.links}
                selfBlockId={block.id}
              />
            ) : (
              <span className="rf-shimmer">正在翻译脚注…</span>
            )}
          </p>
        )}
        <BlockActions
          block={block}
          displayMode={displayMode}
          streaming={isStreaming}
          onJumpPdf={onJumpPdf}
          onRetranslate={onRetranslate}
          onCopy={onCopy}
          onAsk={onAsk}
        />
      </aside>
    );
  }

  // Standard paragraph (with bilingual interleaved pairing or single-language view)
  return (
    <div
      className={
        "rf-block rf-paragraph" +
        (displayMode === "bilingual" ? " is-bilingual" : "") +
        (isStreaming ? " is-streaming" : "") +
        (aligned ? " is-aligned" : "")
      }
      data-page={block.page}
      data-block-id={block.id}
    >
      {showOrig && (
        <p
          className="rf-orig"
          data-align-block={block.id}
          data-align-role="orig"
        >
          <RichParagraph
            text={block.text}
            highlightRange={aligned?.origRange}
            highlightTone="orig"
            highlightSource={aligned?.source}
            focusAnchor={!!aligned && !showTrans}
            blockLinks={block.links}
            selfBlockId={block.id}
          />
        </p>
      )}
      {showTrans && (
        <div
          className="rf-trans"
          data-align-block={block.id}
          data-align-role="trans"
        >
          {block.translation ? (
            <RichParagraph
              text={block.translation}
              pending={isStreaming}
              highlightRange={aligned?.transRange}
              highlightTone="trans"
              highlightSource={aligned?.source}
              focusAnchor={!!aligned}
              blockLinks={block.links}
              selfBlockId={block.id}
            />
          ) : (
            <span className="rf-shimmer">正在翻译段落…</span>
          )}
        </div>
      )}
      <BlockActions
        block={block}
        displayMode={displayMode}
        streaming={isStreaming}
        onJumpPdf={onJumpPdf}
        onRetranslate={onRetranslate}
        onCopy={onCopy}
        onAsk={onAsk}
      />
    </div>
  );
});

export default function ReflowReader({
  viewMode,
  onChangeView,
  outlineOpen,
  onToggleOutline,
  document: ftDoc,
  phase,
  error,
  prefs,
  streamingIds,
  progress,
  currentPage,
  pdfSelection,
  source,
  navRef,
  canGoBack = false,
  canGoForward = false,
  backLabel,
  onGoBack,
  onGoForward,
  onJumpTarget,
  onJumpPdf,
  onSyncPdfScroll,
  onLocatePdf,
  onActivePage,
  onAskBlock,
  onCopyBlock,
  onSettings,
  onUpdatePrefs,
  onPause,
  onResume,
  onReparse,
  onRetranslateAll,
  onRetranslateBlock,
  onCopyMarkdown,
  onExportMarkdown,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [contentByView, setContentByView] = useState<{
    split: MarkdownExportMode;
    bilingual: MarkdownExportMode;
  }>({ split: "translated", bilingual: "bilingual" });
  const contentMode = contentByView[viewMode];
  const setContentMode = (mode: MarkdownExportMode) =>
    setContentByView((prev) => ({ ...prev, [viewMode]: mode }));
  const [syncScroll, setSyncScroll] = useState(true);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(
    null,
  );
  const [manualAlign, setManualAlign] = useState<{
    alignment: SentenceAlignment;
    afterPdfSeq: number;
  } | null>(null);
  const [dismissedPdfSeq, setDismissedPdfSeq] = useState(-1);
  const lastPdfMaxPos = useRef(Math.max(1.01, (ftDoc?.pages ?? 1) + 0.5));
  const scrollOwner = useRef<{
    owner: "pdf" | "reflow" | "focus" | null;
    until: number;
  }>({ owner: null, until: 0 });
  const programmaticScroll = useRef(false);

  const pdfSeq = pdfSelection?.seq ?? 0;
  const activeAlignment = useMemo<SentenceAlignment | null>(() => {
    if (!ftDoc) return null;
    if (manualAlign && manualAlign.afterPdfSeq === pdfSeq) {
      // Re-resolve against latest block text/translation if block was retranslated
      const liveBlock = ftDoc.blocks.find(
        (b) => b.id === manualAlign.alignment.blockId,
      );
      if (liveBlock) {
        return {
          ...manualAlign.alignment,
          origText: liveBlock.text.slice(
            manualAlign.alignment.origRange[0],
            manualAlign.alignment.origRange[1],
          ),
          transText:
            manualAlign.alignment.transRange && liveBlock.translation
              ? liveBlock.translation.slice(
                  manualAlign.alignment.transRange[0],
                  manualAlign.alignment.transRange[1],
                )
              : manualAlign.alignment.transText,
        };
      }
      return manualAlign.alignment;
    }
    if (
      !pdfSelection ||
      !pdfSelection.text.trim() ||
      pdfSeq === dismissedPdfSeq
    )
      return null;
    return alignPdfSelectionToBlocks(
      ftDoc.blocks,
      pdfSelection.page,
      pdfSelection.text,
      pdfSelection.y,
    );
  }, [ftDoc, manualAlign, pdfSelection, pdfSeq, dismissedPdfSeq]);

  const centerAlignmentTarget = (blockId: string, smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const target =
      scroller.querySelector<HTMLElement>('[data-align-focus="true"]') ||
      scroller.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
    if (!target) return;
    programmaticScroll.current = true;
    scrollOwner.current = { owner: "focus", until: performance.now() + 620 };
    const box = scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const desiredTop =
      scroller.scrollTop +
      (rect.top - box.top) -
      Math.max(40, (box.height - rect.height) / 2);
    scroller.scrollTo({
      top: Math.max(0, desiredTop),
      behavior: smooth ? "smooth" : "auto",
    });
    setTimeout(() => {
      programmaticScroll.current = false;
    }, 450);
  };

  // Smoothly focus aligned sentence to the center of the Markdown pane when PDF text is selected.
  const alignFocusKey =
    activeAlignment?.source === "pdf"
      ? `${pdfSeq}:${activeAlignment.blockId}:${activeAlignment.origRange[0]}:${activeAlignment.transRange?.[0] ?? -1}`
      : "";
  useEffect(() => {
    if (!alignFocusKey || !activeAlignment) return;
    const frame = requestAnimationFrame(() => {
      centerAlignmentTarget(activeAlignment.blockId, true);
    });
    return () => cancelAnimationFrame(frame);
  }, [alignFocusKey, activeAlignment]);

  const holdSync = (ms = 800) => {
    scrollOwner.current = {
      owner: "focus",
      until: Math.max(scrollOwner.current.until, performance.now() + ms),
    };
  };

  const selectionTimerRef = useRef<number | null>(null);
  const restoreRafRef = useRef<number | null>(null);
  const windowMouseUpRef = useRef<(() => void) | null>(null);

  const processMarkdownSelection = () => {
    const scroller = scrollRef.current;
    if (!scroller || !ftDoc) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (manualAlign || activeAlignment) {
        setManualAlign(null);
        setDismissedPdfSeq(pdfSeq);
      }
      return;
    }

    const selectedRaw = sel.toString();
    if (selectedRaw.trim().length < 2) {
      return;
    }

    const range = sel.getRangeAt(0);
    if (!scroller.contains(range.commonAncestorContainer)) return;

    const findAlignContainer = (node: Node | null): HTMLElement | null => {
      if (!node) return null;
      const el =
        node.nodeType === Node.ELEMENT_NODE
          ? (node as HTMLElement)
          : node.parentElement;
      const hit = el?.closest<HTMLElement>(
        "[data-align-block][data-align-role]",
      );
      return hit && scroller.contains(hit) ? hit : null;
    };

    let container =
      findAlignContainer(range.startContainer) ||
      findAlignContainer(range.endContainer);
    if (!container) {
      for (const cand of scroller.querySelectorAll<HTMLElement>(
        "[data-align-block][data-align-role]",
      )) {
        if (range.intersectsNode(cand)) {
          container = cand;
          break;
        }
      }
    }
    if (!container) return;

    const blockId = container.dataset.alignBlock;
    const role = container.dataset.alignRole;
    if (!blockId || (role !== "orig" && role !== "trans")) return;

    const block = ftDoc.blocks.find((b) => b.id === blockId);
    if (!block) return;
    const inTranslation = role === "trans";
    const rawText = inTranslation ? block.translation || "" : block.text;
    if (!rawText) return;

    const selInfo = selectionRangeInContainer(container, range, rawText.length);
    if (!selInfo) return;

    const next = alignMarkdownSelectionToBlock(
      block,
      selInfo.rawRange,
      inTranslation,
    );
    if (!next) return;

    const externalStart = !selInfo.startInside
      ? { node: range.startContainer, offset: range.startOffset }
      : null;
    const externalEnd = !selInfo.endInside
      ? { node: range.endContainer, offset: range.endOffset }
      : null;

    setDismissedPdfSeq(pdfSeq);
    setManualAlign({ alignment: next, afterPdfSeq: pdfSeq });

    if (restoreRafRef.current !== null) {
      cancelAnimationFrame(restoreRafRef.current);
    }
    restoreRafRef.current = requestAnimationFrame(() => {
      restoreRafRef.current = null;
      const curSel = window.getSelection();
      if (curSel && !curSel.isCollapsed && curSel.toString() === selectedRaw) {
        return;
      }
      const liveScroller = scrollRef.current;
      if (!liveScroller) return;
      const selector = `[data-align-block="${CSS.escape(blockId)}"][data-align-role="${role}"]`;
      const liveContainer = liveScroller.querySelector<HTMLElement>(selector);
      if (!liveContainer) return;
      restoreRenderedSelection(
        liveContainer,
        selInfo.renderedRange[0],
        selInfo.renderedRange[1],
        selInfo.renderedTotal,
        externalStart,
        externalEnd,
      );
    });

    if (viewMode === "split" && onLocatePdf) {
      holdSync(900);
      onLocatePdf(next.page, next.origText, block.y);
    }
  };

  const processSelectionRef = useRef(processMarkdownSelection);
  useEffect(() => {
    processSelectionRef.current = processMarkdownSelection;
  });

  useEffect(() => {
    return () => {
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
      }
      if (restoreRafRef.current !== null) {
        cancelAnimationFrame(restoreRafRef.current);
      }
      if (windowMouseUpRef.current) {
        window.removeEventListener("mouseup", windowMouseUpRef.current);
        windowMouseUpRef.current = null;
      }
    };
  }, []);

  const scheduleSelectionLocate = () => {
    if (selectionTimerRef.current !== null) {
      window.clearTimeout(selectionTimerRef.current);
    }
    selectionTimerRef.current = window.setTimeout(() => {
      selectionTimerRef.current = null;
      processSelectionRef.current();
    }, 0);
  };

  const handleScrollMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isInteractiveSelectionTarget(e.target)) return;
    if (restoreRafRef.current !== null) {
      cancelAnimationFrame(restoreRafRef.current);
      restoreRafRef.current = null;
    }
    if (windowMouseUpRef.current) {
      window.removeEventListener("mouseup", windowMouseUpRef.current);
      windowMouseUpRef.current = null;
    }
    const onWinUp = () => {
      windowMouseUpRef.current = null;
      scheduleSelectionLocate();
    };
    windowMouseUpRef.current = onWinUp;
    window.addEventListener("mouseup", onWinUp, { once: true });
  };

  const handleScrollMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isInteractiveSelectionTarget(e.target)) return;
    if (windowMouseUpRef.current) {
      window.removeEventListener("mouseup", windowMouseUpRef.current);
      windowMouseUpRef.current = null;
    }
    scheduleSelectionLocate();
  };

  const handleJumpPdf = (page: number, fraction?: number) => {
    holdSync(900);
    onJumpPdf(page, fraction);
  };

  const computeKnots = (maxPdfPos: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return [];
    const scrollerRect = scroller.getBoundingClientRect();
    const maxScroll = Math.max(
      0,
      scroller.scrollHeight - scroller.clientHeight,
    );
    const anchors: { page: number; y: number }[] = [];
    const seen = new Set<number>();
    for (const el of scroller.querySelectorAll<HTMLElement>(
      "[data-page-anchor], [data-page]",
    )) {
      const p = Number(el.dataset.pageAnchor || el.dataset.page);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      const y =
        el.getBoundingClientRect().top -
        scrollerRect.top +
        scroller.scrollTop -
        12;
      anchors.push({ page: p, y });
    }
    return buildScrollKnots(anchors, maxPdfPos, maxScroll);
  };

  const scrollToPage = (page: number, smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const anchor =
      scroller.querySelector<HTMLElement>(`[data-page-anchor="${page}"]`) ||
      scroller.querySelector<HTMLElement>(`[data-page="${page}"]`);
    if (!anchor) return;
    programmaticScroll.current = true;
    scrollOwner.current = { owner: "focus", until: performance.now() + 450 };
    const top =
      anchor.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      16;
    scroller.scrollTo({
      top: Math.max(0, top),
      behavior: smooth ? "smooth" : "auto",
    });
    setTimeout(() => {
      programmaticScroll.current = false;
    }, 360);
  };

  const syncFromPdf = (pos: PdfScrollProgress) => {
    if (viewMode !== "split" || !syncScroll || !ftDoc) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const now = performance.now();
    if (
      scrollOwner.current.owner &&
      scrollOwner.current.owner !== "pdf" &&
      now < scrollOwner.current.until
    ) {
      return;
    }
    lastPdfMaxPos.current = pos.maxPos;
    const knots = computeKnots(pos.maxPos);
    const targetTop = pdfPosToReflowTop(knots, pos.page + pos.fraction);
    if (Math.abs(scroller.scrollTop - targetTop) < 0.5) return;
    scrollOwner.current = { owner: "pdf", until: now + 110 };
    programmaticScroll.current = true;
    scroller.scrollTop = targetTop;
    requestAnimationFrame(() => {
      programmaticScroll.current = false;
    });
  };

  const flashTimerRef = useRef<number | null>(null);
  const flashBlock = (el: HTMLElement) => {
    const scroller = scrollRef.current;
    scroller
      ?.querySelectorAll(".rf-jump-target")
      .forEach((node) => node.classList.remove("rf-jump-target"));
    el.classList.add("rf-jump-target");
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      el.classList.remove("rf-jump-target");
    }, 1800);
  };

  const scrollToTarget = (target: MarkdownLinkTarget, smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let anchor: HTMLElement | null = null;
    if (target.blockId) {
      anchor = scroller.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape(target.blockId)}"]`,
      );
    }
    if (!anchor && ftDoc && typeof target.y === "number") {
      // Pick the block on target.page closest to normalized y coordinate.
      const samePage = ftDoc.blocks.filter(
        (b) => !b.omitted && b.page === target.page,
      );
      if (samePage.length) {
        let best = samePage[0];
        let bestDist = Math.abs(best.y - target.y);
        for (const b of samePage) {
          const d = Math.abs(b.y - target.y);
          if (d < bestDist) {
            best = b;
            bestDist = d;
          }
        }
        anchor = scroller.querySelector<HTMLElement>(
          `[data-block-id="${CSS.escape(best.id)}"]`,
        );
      }
    }
    if (!anchor) {
      anchor =
        scroller.querySelector<HTMLElement>(
          `[data-page-anchor="${target.page}"]`,
        ) ||
        scroller.querySelector<HTMLElement>(`[data-page="${target.page}"]`);
    }
    if (!anchor) return;
    programmaticScroll.current = true;
    scrollOwner.current = { owner: "focus", until: performance.now() + 720 };
    const scrollerRect = scroller.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const top =
      anchorRect.top -
      scrollerRect.top +
      scroller.scrollTop -
      Math.min(120, Math.max(24, scrollerRect.height * 0.2));
    scroller.scrollTo({
      top: Math.max(0, top),
      behavior: smooth ? "smooth" : "auto",
    });
    flashBlock(anchor);
    setTimeout(() => {
      programmaticScroll.current = false;
    }, 420);
  };

  const restoreScrollTop = (top: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    programmaticScroll.current = true;
    scrollOwner.current = { owner: "focus", until: performance.now() + 650 };
    scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    setTimeout(() => {
      programmaticScroll.current = false;
    }, 420);
  };

  const targetIndex = useMemo(
    () => buildMarkdownTargetIndex(ftDoc?.blocks ?? []),
    [ftDoc],
  );

  const linkCtxValue = useMemo<ReflowLinkCtxValue>(
    () => ({
      index: targetIndex,
      onJumpTarget: (target) => {
        if (onJumpTarget) {
          onJumpTarget(target);
        } else {
          scrollToTarget(target, true);
          onJumpPdf(target.page, target.y);
        }
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targetIndex, onJumpTarget, onJumpPdf],
  );

  useImperativeHandle(navRef, () => ({
    goPage: scrollToPage,
    goTarget: scrollToTarget,
    currentScrollTop: () => scrollRef.current?.scrollTop ?? 0,
    restoreScrollTop,
    syncFromPdf,
    holdSync,
  }));

  const didInitialSync = useRef(false);
  useEffect(() => {
    if (didInitialSync.current || viewMode !== "split" || !ftDoc) return;
    didInitialSync.current = true;
    if (currentPage > 1) {
      const frame = requestAnimationFrame(() =>
        scrollToPage(currentPage, false),
      );
      return () => cancelAnimationFrame(frame);
    }
  }, [viewMode, ftDoc, currentPage]);

  // In Split mode, smoothly sync right Markdown scroll proportionally back to the left PDF.
  useEffect(() => {
    if (viewMode !== "split" || !syncScroll || !ftDoc || !onSyncPdfScroll)
      return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    let raf = 0;
    const onScroll = () => {
      const now = performance.now();
      if (
        programmaticScroll.current ||
        (scrollOwner.current.owner &&
          scrollOwner.current.owner !== "reflow" &&
          now < scrollOwner.current.until)
      ) {
        return;
      }
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const ts = performance.now();
        if (
          programmaticScroll.current ||
          (scrollOwner.current.owner &&
            scrollOwner.current.owner !== "reflow" &&
            ts < scrollOwner.current.until)
        ) {
          return;
        }
        scrollOwner.current = { owner: "reflow", until: ts + 110 };
        const knots = computeKnots(
          Math.max(lastPdfMaxPos.current, (ftDoc.pages || 1) + 0.01),
        );
        const mapped = reflowTopToPdfPos(knots, scroller.scrollTop);
        onSyncPdfScroll(mapped.page, mapped.fraction);
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [viewMode, syncScroll, ftDoc, onSyncPdfScroll]);

  // Track visible page in full-width Bilingual mode so Outline stays synchronized.
  useEffect(() => {
    if (viewMode !== "bilingual" || !onActivePage) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    let raf = 0;
    const onScroll = () => {
      if (programmaticScroll.current || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const rect = scroller.getBoundingClientRect();
        const probeY = rect.top + 88;
        let visiblePage = 0;
        for (const el of scroller.querySelectorAll<HTMLElement>(
          "[data-page]",
        )) {
          const r = el.getBoundingClientRect();
          if (r.top <= probeY && r.bottom >= rect.top) {
            visiblePage = Number(el.dataset.page);
          } else if (r.top > probeY) {
            if (!visiblePage) visiblePage = Number(el.dataset.page);
            break;
          }
        }
        if (visiblePage > 0) onActivePage(visiblePage);
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [viewMode, onActivePage, ftDoc?.blocks.length]);

  useEffect(() => {
    if (!lightbox && !activeAlignment) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (lightbox) {
        setLightbox(null);
      } else if (activeAlignment) {
        setManualAlign(null);
        setDismissedPdfSeq(pdfSeq);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, activeAlignment, pdfSeq]);

  const streamingSet = useMemo(() => new Set(streamingIds), [streamingIds]);
  const renderItems = useMemo(
    () => (ftDoc ? buildRenderItems(ftDoc.blocks) : []),
    [ftDoc],
  );

  const percent =
    phase === "extracting"
      ? progress.totalPages > 0
        ? Math.round((progress.parsedPages / progress.totalPages) * 100)
        : 0
      : progress.totalTranslatable > 0
        ? Math.round(
            (progress.translatedCount / progress.totalTranslatable) * 100,
          )
        : 0;

  const busy =
    phase === "loading" || phase === "extracting" || phase === "translating";
  const incomplete =
    !!ftDoc &&
    progress.totalTranslatable > 0 &&
    progress.translatedCount < progress.totalTranslatable;

  return (
    <section
      className={`reflow-pane is-${viewMode}`}
      aria-label={viewMode === "split" ? "全文翻译对照" : "逐段中英对照"}
    >
      <header className="rf-topbar">
        {viewMode === "bilingual" && onToggleOutline && (
          <button
            type="button"
            className={"rf-icon-btn" + (outlineOpen ? " active" : "")}
            aria-label="文献大纲"
            aria-expanded={outlineOpen}
            title="页面缩略图与大纲"
            onClick={onToggleOutline}
          >
            <PanelLeft size={15} />
          </button>
        )}
        <div className="rf-view-switch" role="group" aria-label="阅读视图切换">
          <button
            type="button"
            aria-pressed={false}
            title="返回原版 PDF 视图"
            onClick={() => onChangeView("pdf")}
          >
            <FileText size={13} />
            <span>原版</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "split"}
            title="左侧原版 PDF + 右侧重排译文"
            onClick={() => onChangeView("split")}
          >
            <Columns2 size={13} />
            <span>左右对照</span>
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "bilingual"}
            title="逐段中英对照重排视图"
            onClick={() => onChangeView("bilingual")}
          >
            <BookOpenText size={13} />
            <span>逐段对照</span>
          </button>
        </div>

        <div
          className="rf-content-switch"
          role="group"
          aria-label="译文显示模式"
        >
          {(
            [
              ["translated", "译文"],
              ["bilingual", "双语"],
              ["original", "原文"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={contentMode === id}
              onClick={() => setContentMode(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="rf-spacer" />

        {(canGoBack || canGoForward) && (
          <div className="rf-jump-nav" role="group" aria-label="跳转历史">
            {canGoBack && onGoBack && (
              <button
                type="button"
                className="rf-jump-btn"
                title={
                  backLabel ? `返回 ${backLabel} (Alt+←)` : "返回上一处 (Alt+←)"
                }
                aria-label={backLabel ? `返回${backLabel}` : "返回上一处"}
                onClick={onGoBack}
              >
                <ArrowLeft size={12} />
                <span>{backLabel ? `返回${backLabel}` : "返回"}</span>
              </button>
            )}
            {canGoForward && onGoForward && (
              <button
                type="button"
                className="rf-jump-btn is-icon"
                title="前进到下一处 (Alt+→)"
                aria-label="前进到下一处"
                onClick={onGoForward}
              >
                <ArrowRight size={12} />
              </button>
            )}
          </div>
        )}

        {viewMode === "split" && (
          <button
            type="button"
            className={"rf-icon-btn" + (syncScroll ? " active" : "")}
            aria-pressed={syncScroll}
            title={syncScroll ? "已开启同步滚动" : "同步滚动已关闭"}
            onClick={() => setSyncScroll((v) => !v)}
          >
            {syncScroll ? <Link2 size={14} /> : <Link2Off size={14} />}
          </button>
        )}

        {phase === "translating" ? (
          <button
            type="button"
            className="rf-pill-btn"
            title="暂停全文翻译"
            onClick={onPause}
          >
            <Pause size={12} />
            <span>
              {progress.translatedCount}/{progress.totalTranslatable}
            </span>
          </button>
        ) : phase === "extracting" || phase === "loading" ? (
          <span className="rf-status-pill" role="status">
            <LoaderCircle size={12} className="spin" />
            <span>
              {phase === "loading"
                ? "载入中…"
                : `解析 ${progress.parsedPages}/${progress.totalPages} 页`}
            </span>
          </span>
        ) : incomplete ? (
          <button
            type="button"
            className="rf-pill-btn primary"
            title={
              source.configured ? "继续翻译剩余段落" : "配置模型后开始全文翻译"
            }
            onClick={source.configured ? onResume : onSettings}
          >
            <Play size={12} />
            <span>
              {progress.translatedCount > 0
                ? `继续翻译 (${progress.translatedCount}/${progress.totalTranslatable})`
                : "开始翻译"}
            </span>
          </button>
        ) : ftDoc ? (
          <span className="rf-status-pill done">
            <Check size={12} />
            <span>已译完</span>
          </span>
        ) : null}

        <Popover
          className="rf-popover"
          triggerClass="rf-icon-btn"
          label="导出 Markdown"
          trigger={
            <>
              <Download size={14} />
              <ChevronDown size={11} />
            </>
          }
        >
          <button
            type="button"
            disabled={!ftDoc}
            onClick={() => void onExportMarkdown("translated", "zip")}
          >
            <Download size={14} />
            导出译文 Markdown（含图片 .zip）
          </button>
          <button
            type="button"
            disabled={!ftDoc}
            onClick={() => void onExportMarkdown("bilingual", "zip")}
          >
            <Download size={14} />
            导出中英对照 Markdown（含图片 .zip）
          </button>
          <button
            type="button"
            disabled={!ftDoc}
            onClick={() => void onExportMarkdown("original", "zip")}
          >
            <Download size={14} />
            导出原文 Markdown（含图片 .zip）
          </button>
          <button
            type="button"
            disabled={!ftDoc}
            onClick={() => onCopyMarkdown(contentMode)}
          >
            <Copy size={14} />
            复制当前 Markdown 文本
          </button>
        </Popover>

        <Popover
          className="rf-popover"
          triggerClass="rf-icon-btn"
          label="全文翻译设置"
          trigger={<SlidersHorizontal size={14} />}
        >
          <label className="rf-opt-row">
            <span>目标语言</span>
            <select
              aria-label="全文翻译语言"
              value={prefs.lang}
              onChange={(e) => onUpdatePrefs({ lang: e.target.value })}
            >
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="rf-opt-row">
            <span>学术严谨模式</span>
            <input
              type="checkbox"
              checked={prefs.academic}
              onChange={(e) => onUpdatePrefs({ academic: e.target.checked })}
            />
          </label>
          <div className="rf-opt-row">
            <span>正文字号</span>
            <div className="rf-font-step">
              <button
                type="button"
                aria-label="减小字号"
                disabled={prefs.fontSize <= 13}
                onClick={() =>
                  onUpdatePrefs({ fontSize: Math.max(13, prefs.fontSize - 1) })
                }
              >
                <Minus size={12} />
              </button>
              <span>{prefs.fontSize}</span>
              <button
                type="button"
                aria-label="增大字号"
                disabled={prefs.fontSize >= 22}
                onClick={() =>
                  onUpdatePrefs({ fontSize: Math.min(22, prefs.fontSize + 1) })
                }
              >
                <Plus size={12} />
              </button>
            </div>
          </div>
          <button
            type="button"
            disabled={busy || !ftDoc}
            onClick={onRetranslateAll}
          >
            <RefreshCw size={14} />
            重新翻译全文
          </button>
          <button type="button" disabled={busy} onClick={onReparse}>
            <RotateCcw size={14} />
            重新解析 PDF 版面与图表
          </button>
        </Popover>
      </header>

      {(phase === "extracting" || phase === "translating") && (
        <div
          className="rf-progress-track"
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="rf-progress-fill"
            style={{ width: `${Math.max(4, percent)}%` }}
          />
        </div>
      )}

      {error && (
        <div className="rf-banner" role="alert">
          <span>{error}</span>
          <div className="rf-banner-actions">
            {!source.configured ? (
              <button type="button" onClick={onSettings}>
                配置模型
              </button>
            ) : (
              <button type="button" onClick={onResume}>
                重试
              </button>
            )}
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        className="rf-scroll"
        style={{ "--rf-size": `${prefs.fontSize}px` } as React.CSSProperties}
        onMouseDown={handleScrollMouseDown}
        onMouseUp={handleScrollMouseUp}
      >
        {!ftDoc ? (
          <div className="rf-empty">
            <LoaderCircle size={24} className="spin" />
            <p>
              {phase === "loading"
                ? "正在载入全文译文…"
                : "正在整理全文排版与图表…"}
            </p>
          </div>
        ) : (
          <ReflowLinkCtx.Provider value={linkCtxValue}>
            <article className={`rf-article is-${contentMode}`}>
              {renderItems.map((item) => {
                const blockId =
                  item.type === "figure-group" ? item.visual.id : item.block.id;
                const captionId =
                  item.type === "figure-group" ? item.caption?.id : undefined;

                return (
                  <ReflowItemCard
                    key={blockId}
                    item={item}
                    displayMode={contentMode}
                    isStreaming={streamingSet.has(blockId)}
                    isCaptionStreaming={
                      !!captionId && streamingSet.has(captionId)
                    }
                    alignment={
                      activeAlignment &&
                      (activeAlignment.blockId === blockId ||
                        activeAlignment.blockId === captionId)
                        ? activeAlignment
                        : null
                    }
                    onJumpPdf={handleJumpPdf}
                    onRetranslate={onRetranslateBlock}
                    onCopy={onCopyBlock}
                    onAsk={onAskBlock}
                    onZoomImage={(src, alt) => setLightbox({ src, alt })}
                  />
                );
              })}
            </article>
          </ReflowLinkCtx.Provider>
        )}
      </div>

      {lightbox && (
        <div
          className="rf-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="放大查看图表"
          onClick={() => setLightbox(null)}
        >
          <button
            type="button"
            className="rf-lightbox-close"
            aria-label="关闭预览"
            onClick={() => setLightbox(null)}
          >
            <X size={18} />
          </button>
          <div
            className="rf-lightbox-inner"
            onClick={(e) => e.stopPropagation()}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={lightbox.src} alt={lightbox.alt} />
            {lightbox.alt && <p>{lightbox.alt}</p>}
          </div>
        </div>
      )}
    </section>
  );
}
