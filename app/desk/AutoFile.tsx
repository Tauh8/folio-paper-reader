import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  FolderInput,
  LoaderCircle,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { Paper, Source } from "./data";
import FolioSpark from "./FolioSpark";
import { Dialog } from "./Dialogs";
import { localApi } from "./workspace";
import {
  type Advice,
  type Filing,
  type MetadataKey,
  type MetadataPatch,
  buildMetadataDiffs,
  hasMetadata,
  metadataKeys,
  placement,
  recommendations,
  within,
} from "./filing";

const metaLabels: Record<MetadataKey, string> = {
  authors: "作者",
  venue: "来源",
  year: "年份",
  translatedTitle: "译名",
  doi: "DOI",
  abstract: "摘要",
};

type Row = ReturnType<typeof recommendations>[number];
type Props = {
  papers: Paper[];
  folders: string[];
  stateMetadata?: Record<string, Partial<Paper>>;
  scope: string;
  initial: string;
  source: Source;
  close: () => void;
  settings: () => void;
  apply: (f: Filing) => void;
};
export default function AutoFile({
  papers,
  folders,
  stateMetadata,
  scope,
  initial,
  source,
  close,
  settings,
  apply,
}: Props) {
  const [root, setRoot] = useState(initial),
    [instruction, setInstruction] = useState(""),
    [create, enableNew] = useState(true),
    [enrichMetadata, setEnrichMetadata] = useState(true),
    [includeAbstract, shareAbstract] = useState(false);
  const [error, fail] = useState(""),
    [busy, start] = useState(false),
    [rows, setRows] = useState<Row[]>([]),
    [query, search] = useState(""),
    [limit, show] = useState(50);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const batch = enrichMetadata ? 10 : 24;
  const existing = root ? folders.filter((p) => within(p, root)) : folders;
  const choices = Array.from(
    new Set([
      ...existing,
      ...rows.map((row) => row.suggestion).filter(Boolean),
    ]),
  );
  const actionable = (r: Row) =>
    r.destination !== r.paper.folder || hasMetadata(r.metadata);
  const chosen = rows.filter((r) => r.checked && actionable(r));
  const chosenMoves = chosen.filter((r) => r.destination !== r.paper.folder);
  const chosenMeta = chosen.filter((r) => hasMetadata(r.metadata));
  const plan = placement(
    chosenMoves.map(({ paper, destination }) => ({
      id: paper.id,
      from: paper.folder,
      to: destination,
    })),
    folders,
    [],
    buildMetadataDiffs(
      chosenMeta.map(({ paper, metadata }) => ({
        id: paper.id,
        patch: metadata,
      })),
      stateMetadata,
    ),
  );
  const filtered = rows
    .map((r, i) => ({ ...r, i }))
    .filter((r) =>
      [
        r.paper.title,
        r.paper.folder,
        r.destination,
        r.reason,
        ...metadataKeys.map((k) => String(r.metadata[k] ?? "")),
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
  const change = (i: number, patch: Partial<Row>) =>
    setRows((prev) =>
      prev.map((row, n) => (n === i ? { ...row, ...patch } : row)),
    );
  const updateMeta = (i: number, key: MetadataKey, raw: string) =>
    setRows((prev) =>
      prev.map((row, n) => {
        if (n !== i) return row;
        const nextMeta: MetadataPatch = { ...row.metadata };
        const trimmed = raw.trim();
        if (!trimmed) {
          delete nextMeta[key];
        } else if (key === "year") {
          const parsed = Number(trimmed);
          if (Number.isInteger(parsed) && parsed >= 1900 && parsed <= 2100) {
            nextMeta.year = parsed;
          } else {
            delete nextMeta.year;
          }
        } else {
          nextMeta[key] = trimmed;
        }
        const canApply =
          row.destination !== row.paper.folder || hasMetadata(nextMeta);
        return {
          ...row,
          metadata: nextMeta,
          checked: canApply ? row.checked : false,
        };
      }),
    );
  const grouped = filtered.filter(actionable);
  const all = grouped.length > 0 && grouped.every((r) => r.checked);
  function toggleAll() {
    const ids = new Set(grouped.map((r) => r.i));
    setRows(rows.map((r, i) => (ids.has(i) ? { ...r, checked: !all } : r)));
  }
  async function suggest() {
    if (busy || !instruction.trim()) return;
    const c = new AbortController();
    controller.current = c;
    fail("");
    start(true);
    search("");
    show(50);
    const known = new Set([
        ...existing,
        ...rows.map((r) => r.suggestion).filter(Boolean),
      ]),
      done = [...rows];
    try {
      for (let i = done.length; i < papers.length; i += batch) {
        const group = papers.slice(i, i + batch);
        const { items } = await localApi<{ items: Advice[] }>(
          "organize",
          {
            instruction: instruction.trim(),
            create,
            enrichMetadata,
            includeAbstract: enrichMetadata || includeAbstract,
            root,
            share: true,
            target: [source.base, source.model],
            folders: Array.from(known).slice(0, 240),
            papers: group.map(
              ({
                id,
                title,
                authors,
                venue,
                year,
                folder,
                abstract,
                translatedTitle,
                doi,
              }) => ({
                ...(enrichMetadata ? { id } : {}),
                title,
                authors,
                venue,
                year,
                folder,
                ...(enrichMetadata ? { translatedTitle, doi } : {}),
                abstract:
                  enrichMetadata || includeAbstract
                    ? abstract?.slice(0, 450)
                    : undefined,
              }),
            ),
          },
          c.signal,
        );
        if (c.signal.aborted) return;
        const next = recommendations(group, items, root, existing, create);
        for (const r of next) if (r.suggestion) known.add(r.suggestion);
        done.push(...next);
        setRows([...done]);
      }
    } catch (e) {
      if (!c.signal.aborted)
        fail(e instanceof Error ? e.message : "生成失败，请重试。");
    } finally {
      if (controller.current === c) {
        controller.current = null;
        start(false);
      }
    }
  }
  const preview = rows.length > 0 && !busy;
  const more = rows.length < papers.length;
  const actionLabel =
    chosenMoves.length && chosenMeta.length
      ? `确认应用（${chosen.length} 篇）`
      : chosenMeta.length
        ? `确认补全 ${chosenMeta.length} 篇元信息`
        : `确认移动 ${chosenMoves.length} 篇`;
  return (
    <Dialog
      className={"modal auto-file" + (preview ? " preview" : "")}
      title="AI 整理"
      onClose={close}
    >
      <div className="modal-head">
        <h2>
          <FolioSpark /> {preview ? "核对整理建议" : "AI 整理"}
        </h2>
        <button
          className="icon-btn"
          aria-label="关闭"
          title="关闭"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="filing-scope">
        {scope} · {papers.length} 篇{" "}
        <span>{source.configured ? source.model : "尚未连接模型"}</span>
      </div>
      {busy ? (
        <div className="plan-progress" role="status">
          <LoaderCircle className="spin" />
          <strong>
            正在分析第 {Math.floor(rows.length / batch) + 1} /{" "}
            {Math.ceil(papers.length / batch)} 批
          </strong>
          <progress value={rows.length} max={papers.length} />
          <p>
            已分析 {rows.length} 篇
            {enrichMetadata ? "（含 PDF 首页元信息提取）" : ""}
            ，尚未修改文献库。
          </p>
          <button
            className="quiet-btn"
            onClick={() => controller.current?.abort()}
          >
            {rows.length ? "停止并查看已有建议" : "停止分析"}
          </button>
        </div>
      ) : preview ? (
        <>
          <div className="plan-controls">
            <label>
              <input
                type="checkbox"
                checked={all}
                disabled={!grouped.length}
                onChange={toggleAll}
              />
              全选可应用项
            </label>
            <label className="plan-query">
              <Search size={15} />
              <input
                placeholder="筛选标题、目录、元信息或理由"
                aria-label="筛选整理建议"
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  show(50);
                }}
              />
            </label>
          </div>
          <div className="plan-results">
            {filtered
              .slice(0, limit)
              .map(({ paper, destination, metadata, reason, checked, i }) => {
                const metaEntries = metadataKeys.filter(
                  (k) => metadata[k] !== undefined,
                );
                const canCheck =
                  destination !== paper.folder || metaEntries.length > 0;
                return (
                  <div className="plan-item" key={paper.id}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!canCheck}
                      aria-label={"应用建议 " + paper.title}
                      onChange={(e) => change(i, { checked: e.target.checked })}
                    />
                    <div>
                      <strong title={paper.title}>{paper.title}</strong>
                      <div className="plan-dest">
                        <span title={paper.folder}>
                          {paper.folder || "未分类"}
                        </span>
                        <ArrowRight size={14} />
                        <select
                          value={destination}
                          aria-label={"目标文件夹 " + paper.title}
                          onChange={(e) =>
                            change(i, {
                              destination: e.target.value,
                              checked:
                                e.target.value !== paper.folder ||
                                metaEntries.length > 0,
                              reason:
                                e.target.value !== paper.folder
                                  ? "已手动调整"
                                  : reason,
                            })
                          }
                        >
                          <option value={paper.folder}>
                            原位置 · {paper.folder || "未分类"}
                          </option>
                          {choices
                            .filter(
                              (f) =>
                                f !== paper.folder &&
                                (!root || within(f, root)),
                            )
                            .map((f) => (
                              <option key={f} value={f}>
                                {folders.includes(f) ? "" : "新建 · "}
                                {f}
                              </option>
                            ))}
                        </select>
                      </div>
                      {metaEntries.length > 0 && (
                        <div className="plan-meta" aria-label="补全元信息">
                          {metaEntries.map((key) => (
                            <label key={key} className="plan-meta-field">
                              <span>{metaLabels[key]}</span>
                              <input
                                type="text"
                                defaultValue={String(metadata[key] ?? "")}
                                aria-label={`${metaLabels[key]} ${paper.title}`}
                                onBlur={(e) =>
                                  updateMeta(i, key, e.target.value)
                                }
                              />
                              <button
                                type="button"
                                className="plan-meta-drop"
                                title={`忽略此项${metaLabels[key]}`}
                                aria-label={`忽略${metaLabels[key]}`}
                                onClick={() => updateMeta(i, key, "")}
                              >
                                <X size={12} />
                              </button>
                            </label>
                          ))}
                        </div>
                      )}
                      <small>{reason}</small>
                    </div>
                  </div>
                );
              })}
            {!filtered.length && <p>没有匹配的建议</p>}
            {limit < filtered.length && (
              <button className="quiet-btn" onClick={() => show(limit + 50)}>
                再显示 50 条
              </button>
            )}
          </div>
          <div className="plan-count">
            已选 {chosen.length} 篇
            {chosenMoves.length > 0 && ` · 移动 ${chosenMoves.length} 篇`}
            {chosenMeta.length > 0 && ` · 补全 ${chosenMeta.length} 篇元信息`}
            {plan.add.length > 0 && ` · 新建 ${plan.add.length} 个文件夹`}
            {more && " · 其余 " + (papers.length - rows.length) + " 篇尚未分析"}
          </div>
        </>
      ) : (
        <div className="plan-setup">
          <label>
            整理要求
            <textarea
              autoFocus
              rows={3}
              maxLength={1200}
              value={instruction}
              placeholder="例如，按研究主题归类并补全缺失的作者、会议和年份；综述单独放，拿不准的留在原处。"
              onChange={(e) => setInstruction(e.target.value)}
            />
          </label>
          <div className="plan-examples">
            {[
              "按研究主题归类并补全作者和会议",
              "仅补全缺失的作者、会议、年份和译名",
              "按年份和会议分层",
              "综述单独归档",
            ].map((text) => (
              <button key={text} onClick={() => setInstruction(text)}>
                {text}
              </button>
            ))}
          </div>
          <label>
            整理到
            <select value={root} onChange={(e) => setRoot(e.target.value)}>
              <option value="">整个文献库</option>
              {folders.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={create}
              onChange={(e) => enableNew(e.target.checked)}
            />{" "}
            允许建议新建文件夹
          </label>
          <label>
            <input
              type="checkbox"
              checked={enrichMetadata}
              onChange={(e) => setEnrichMetadata(e.target.checked)}
            />{" "}
            阅读论文首页内容以补全缺失元信息（作者、会议/期刊、年份、译名、DOI、摘要）
          </label>
          {!enrichMetadata && (
            <label>
              <input
                type="checkbox"
                checked={includeAbstract}
                onChange={(e) => shareAbstract(e.target.checked)}
              />{" "}
              使用已有摘要（每篇最多 450 字符）
            </label>
          )}
          <p>
            {enrichMetadata ? (
              <>
                生成时会在本机提取这 {papers.length}{" "}
                篇论文的首页文字与书目信息（若有路线图精读缓存一并参考），连同整理要求和目录名发送给所选模型，用于分类并补全元信息。共{" "}
                {Math.ceil(papers.length / batch)} 批，可能计费。原始 PDF
                文件留在本机，确认后才更新文献库。
              </>
            ) : (
              <>
                生成时向所选模型发送整理要求、目录名称和这 {papers.length}{" "}
                篇的标题、作者、年份及期刊或会议
                {includeAbstract ? "和摘要节选" : ""}。共{" "}
                {Math.ceil(papers.length / batch)} 批，可能计费。PDF
                留在本机，确认后才更新文献库中的位置。
              </>
            )}
            {existing.length > 240 &&
              " 每批最多参考 240 个目标目录，建议缩小范围。"}
          </p>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {!busy && (
        <div className="dialog-actions">
          <button
            className="quiet-btn"
            onClick={
              preview
                ? () => {
                    setRows([]);
                    fail("");
                  }
                : close
            }
          >
            {preview ? "修改要求" : "取消"}
          </button>
          {preview && more && (
            <button className="quiet-btn" onClick={() => void suggest()}>
              继续分析
            </button>
          )}
          {!source.configured ? (
            <button className="primary" onClick={settings}>
              设置模型
            </button>
          ) : preview ? (
            <button
              className="primary"
              disabled={!chosen.length}
              onClick={() => apply(plan)}
            >
              {chosenMoves.length ? (
                <FolderInput size={16} />
              ) : (
                <Sparkles size={16} />
              )}
              {actionLabel}
            </button>
          ) : (
            <button
              className="primary"
              disabled={
                !instruction.trim() ||
                !papers.length ||
                (!create && !existing.length && !enrichMetadata)
              }
              onClick={() => void suggest()}
            >
              <Check size={16} />
              生成建议
            </button>
          )}
        </div>
      )}
    </Dialog>
  );
}
