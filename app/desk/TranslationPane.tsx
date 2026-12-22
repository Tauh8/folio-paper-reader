import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  BookOpenText,
  ChevronDown,
  Columns2,
  Copy,
  Languages,
  ListPlus,
  LoaderCircle,
  LockKeyhole,
  LocateFixed,
  MessagesSquare,
  NotebookPen,
  PenLine,
  RefreshCw,
  Settings2,
  SquarePlus,
  Trash2,
  X,
} from "lucide-react";
import { readLocal, saveLocal, type Source } from "./data";
import { pageLabel, type Segment } from "./marks";
import type { MarkApi } from "./PaperMarks";
import type { Excerpt } from "./selection";
import Markdown from "./Markdown";
import OriginalExcerpt from "./OriginalExcerpt";
import Popover from "./Popover";
import { useSelectionTranslation } from "./useSelectionTranslation";

const languages = ["简体中文", "繁體中文", "English", "日本語"];
const sizes = [14, 16, 18, 20];
const prefKey = "reader-translation";
type Preferences = { lang: string; academic: boolean; fontSize: number };
export type CaptureMode = "replace" | "locked" | "append";
function loadPreferences(): Preferences {
  const stored = readLocal<Partial<Preferences>>(prefKey, {});
  return {
    lang:
      stored.lang && languages.includes(stored.lang)
        ? stored.lang
        : languages[0],
    academic: stored.academic === true,
    fontSize:
      stored.fontSize && sizes.includes(stored.fontSize)
        ? stored.fontSize
        : sizes[0],
  };
}

type Props = {
  active: boolean;
  automatic: boolean;
  toggleAutomatic: () => void;
  requested: boolean;
  translate: () => void;
  visible: boolean;
  source: Source;
  excerpt: Excerpt;
  parts: Segment[];
  mode: CaptureMode;
  changeMode: (value: CaptureMode) => void;
  markApi: RefObject<MarkApi | null>;
  copy: (value: string) => void;
  ask: () => void;
  draw: () => void;
  clear: () => void;
  locate: () => void;
  settings: () => void;
  openFullText?: (mode: "split" | "bilingual") => void;
};

export default function TranslationPane({
  active,
  automatic,
  toggleAutomatic,
  requested,
  translate,
  visible,
  source,
  excerpt,
  parts,
  mode,
  changeMode,
  markApi,
  copy,
  ask,
  draw,
  clear,
  locate,
  settings,
  openFullText,
}: Props) {
  const [{ lang, academic, fontSize }, setPrefs] = useState(loadPreferences);
  const [retry, setRetry] = useState(0);
  const [fragment, setFragment] = useState<{
    text: string;
    offset: number;
    key: string;
  } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { text: picked, anchors, page, runs } = excerpt;
  const enabled = automatic || requested;
  const { translationKey, translation, transErr, transBusy } =
    useSelectionTranslation(
      active && enabled,
      source,
      lang,
      academic,
      enabled ? picked : "",
      retry,
    );
  const complete = !!translation && !transBusy && !transErr;
  function configure(change: Partial<Preferences>) {
    const next = { lang, academic, fontSize, ...change };
    setPrefs(next);
    try {
      saveLocal(prefKey, next);
    } catch {
      /* Preferences remain available in this tab. */
    }
  }
  useLayoutEffect(() => {
    panel.current
      ?.querySelectorAll(".translation-scroll,.original-scroll")
      .forEach((el) => (el.scrollTop = 0));
  }, [excerpt, translationKey, retry]);

  function readTranslationSelection() {
    const sel = window.getSelection();
    const el = panel.current?.querySelector(".translated");
    if (!complete || !sel?.rangeCount || sel.isCollapsed || !el)
      return setFragment(null);
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return setFragment(null);
    const prefix = range.cloneRange();
    prefix.selectNodeContents(el);
    prefix.setEnd(range.startContainer, range.startOffset);
    const raw = sel.toString();
    setFragment({
      text: raw.trim(),
      offset: prefix.toString().length + raw.length - raw.trimStart().length,
      key: translationKey,
    });
  }
  return (
    <div ref={panel} className="translation-pane" hidden={!visible}>
      <div className="translation-toolbar">
        <div className="translate-modes" role="group" aria-label="翻译模式">
          <button
            aria-label="通用翻译"
            aria-pressed={!academic}
            onClick={() => configure({ academic: false })}
          >
            通用
          </button>
          <button
            aria-label="学科翻译"
            aria-pressed={academic}
            title="优先使用学术术语"
            onClick={() => configure({ academic: true })}
          >
            学科
          </button>
        </div>
        <label className="translation-lang">
          <select
            aria-label="译文语言"
            value={lang}
            onChange={(e) => configure({ lang: e.target.value })}
          >
            {languages.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          <ChevronDown />
        </label>
        <Popover
          className="translation-options"
          label="翻译选项"
          trigger={<Settings2 />}
        >
          <label>
            译文字号
            <select
              value={fontSize}
              aria-label="译文字号"
              onChange={(e) => configure({ fontSize: Number(e.target.value) })}
            >
              {sizes.map((n) => (
                <option key={n} value={n}>
                  {n} 号
                </option>
              ))}
            </select>
          </label>
          <label>
            <Languages />
            划词自动翻译
            <input
              type="checkbox"
              checked={automatic}
              onChange={toggleAutomatic}
            />
          </label>
          <label title="保留本次选段，暂停自动翻译">
            <LockKeyhole />
            锁定当前选段
            <input
              type="checkbox"
              checked={mode === "locked"}
              disabled={!picked}
              onChange={(e) =>
                changeMode(e.target.checked ? "locked" : "replace")
              }
            />
          </label>
          <label title="将之后选中的文字追加到原文">
            <ListPlus />
            连续划词
            <input
              type="checkbox"
              checked={mode === "append"}
              onChange={(e) =>
                changeMode(e.target.checked ? "append" : "replace")
              }
            />
          </label>
          <button
            disabled={!picked}
            onClick={() => {
              setFragment(null);
              clear();
            }}
          >
            <Trash2 />
            清空选段
          </button>
        </Popover>
      </div>
      {mode !== "replace" && (
        <div className="capture-notice" role="status">
          {mode === "locked" ? (
            <>
              <LockKeyhole />
              已锁定当前选段
            </>
          ) : (
            <>
              <ListPlus />
              连续划词将合并翻译
            </>
          )}
          <button
            onClick={() => changeMode("replace")}
            aria-label={mode === "locked" ? "解除锁定" : "关闭连续划词"}
          >
            <X />
          </button>
        </div>
      )}
      {!picked ? (
        <div className="selection-empty">
          <svg
            width="82"
            height="58"
            viewBox="0 0 82 58"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="6"
              y="3"
              width="70"
              height="52"
              rx="7"
              fill="white"
              stroke="#ccdcd5"
            />
            <path
              d="M17 15H54 M17 36H65 M17 43H41"
              stroke="#c2d3cb"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <rect
              x="14"
              y="21"
              width="38"
              height="10"
              rx="1.5"
              fill="#c4e7d9"
            />
            <path
              d="M18 26H45"
              stroke="#34816d"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <path
              d="M49 19Q53 19 53 22V30Q53 33 49 33M57 19Q53 19 53 22M57 33Q53 33 53 30"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
          <strong>
            {automatic ? "选中文字即可翻译" : "选中文字，点击「翻译」"}
          </strong>
          <p>双击选词，或拖动选择段落</p>
          <label className="auto-preference">
            <input
              type="checkbox"
              checked={automatic}
              onChange={toggleAutomatic}
            />
            划词自动翻译
          </label>
          {openFullText && (
            <div className="fulltext-launch">
              <button
                type="button"
                className="quiet-btn"
                onClick={() => openFullText("split")}
              >
                <Columns2 size={14} />
                全文翻译
              </button>
              <button
                type="button"
                className="quiet-btn"
                onClick={() => openFullText("bilingual")}
              >
                <BookOpenText size={14} />
                逐段中英对照
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="split-translation">
          <section className="translation-section" aria-label="译文">
            <div className="selection-label output-label">
              <strong>译文</strong>
              {transBusy && <LoaderCircle className="spin" />}
              <div className="grow" />
              <button
                aria-label="译文批注"
                title="将译文保存为批注"
                disabled={!complete}
                onClick={() =>
                  markApi.current?.note(translation, picked, parts)
                }
              >
                <SquarePlus />
                译文批注
              </button>
              <button
                aria-label="复制译文"
                title="复制译文"
                disabled={!translation}
                onClick={() => copy(translation)}
              >
                <Copy />
              </button>
            </div>
            <div
              className="translation-scroll"
              tabIndex={0}
              role="region"
              aria-label="翻译内容"
              onPointerUp={readTranslationSelection}
              onKeyUp={readTranslationSelection}
            >
              {!enabled ? (
                <div className="manual-translation">
                  <button className="quiet-btn" onClick={translate}>
                    <Languages size={15} />
                    翻译本次选段
                  </button>
                  <label className="auto-preference">
                    <input
                      type="checkbox"
                      checked={automatic}
                      onChange={toggleAutomatic}
                    />
                    划词自动翻译
                  </label>
                </div>
              ) : translation ? (
                <div
                  className="translated"
                  aria-live="polite"
                  aria-busy={transBusy}
                  style={{ fontSize }}
                >
                  <Markdown text={translation} pending={transBusy} />
                </div>
              ) : (
                transBusy && (
                  <div className="translation-pending" role="status">
                    正在翻译…
                  </div>
                )
              )}
              {transErr && (
                <div className="translation-failure" role="alert">
                  <p>{transErr}</p>
                  <button onClick={() => setRetry((n) => n + 1)}>
                    <RefreshCw />
                    重试
                  </button>
                  <button onClick={settings}>模型设置</button>
                </div>
              )}
            </div>
            {fragment?.text && fragment.key === translationKey && complete && (
              <button
                className="align-selection"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() =>
                  markApi.current?.align(
                    fragment.text,
                    translation,
                    picked,
                    anchors,
                    fragment.offset,
                  )
                }
              >
                定位原文并批注
              </button>
            )}
          </section>
          <section className="original-section" aria-label="原文">
            <div className="selection-label original-label">
              <strong>原文</strong>
              <button
                className="locate-excerpt"
                title="回到原文选段"
                onClick={locate}
              >
                <small>{pageLabel(parts, page)}</small>
                <LocateFixed />
              </button>
              <div className="grow" />
              <button
                aria-label="复制原文"
                title="复制原文"
                onClick={() => copy(picked)}
              >
                <Copy />
              </button>
            </div>
            <div
              className="original-scroll"
              tabIndex={0}
              role="region"
              aria-label="选中的原文"
            >
              <OriginalExcerpt runs={runs} text={picked} size={fontSize} />
            </div>
            <div className="selection-actions">
              <button onClick={() => markApi.current?.note("", picked, parts)}>
                <NotebookPen />
                写批注
              </button>
              <button onClick={draw} title="在论文上手写批注">
                <PenLine />
                手写
              </button>
              <button
                aria-label="向助手提问"
                title="引用所选原文向助手提问"
                onClick={ask}
              >
                <MessagesSquare />
                提问
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
