"use client";
import { useMemo, useState } from "react";
import { Search, X, Folder, Check, Minus } from "lucide-react";
import type { Paper } from "./data";
import { Dialog } from "./Dialogs";
import {
  matchPapers,
  limitFor,
  paperGroups,
  toggleGroup,
  type Scope,
} from "./researchScope";

export default function ResearchPapers({
  papers,
  selected,
  scope,
  apply,
  close,
}: {
  papers: Paper[];
  selected: Paper[];
  scope: Scope;
  apply: (ids: string[]) => void;
  close: () => void;
}) {
  const [ids, setIds] = useState(() => selected.map((p) => p.id));
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"文献" | "文件夹" | "已选">("文献");
  const [limit, setLimit] = useState(60);
  const citations = scope === "citations";
  const max = limitFor(scope);
  const picked = new Set(ids);
  const groups = useMemo(() => paperGroups(papers, scope), [papers, scope]);
  const folders = groups.filter(([path]) =>
    path.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const pinned = new Set(selected.map((p) => p.id));
  const matches = matchPapers(
    tab === "已选"
      ? papers.filter((p) => picked.has(p.id))
      : [...selected, ...papers.filter((p) => !pinned.has(p.id))],
    query,
  );
  const selectable = matches
    .filter((p) => citations || p.availability !== "reference")
    .map((p) => p.id);
  const all = selectable.length > 0 && selectable.every((id) => picked.has(id));
  const overflow = toggleGroup(ids, selectable).length > max;
  const isFolder = tab === "文件夹";
  const count = isFolder ? folders.length : matches.length;
  return (
    <Dialog className="studio research-picker" title="选择文献" onClose={close}>
      <header>
        <h2>选择文献</h2>
        <button aria-label="取消选择" onClick={close}>
          <X />
        </button>
      </header>
      <div className="scope-nav">
        <div className="folio-segment">
          {(["文献", "文件夹", "已选"] as const).map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                setQuery("");
                setTab(t);
                setLimit(60);
              }}
            >
              {t}
              {t === "已选" && " " + ids.length}
            </button>
          ))}
        </div>
        {!isFolder && tab !== "已选" && selectable.length > 0 && !overflow && (
          <button onClick={() => setIds(toggleGroup(ids, selectable))}>
            {all ? "取消全选" : query ? "全选结果" : "全选"} ·{" "}
            {selectable.length}
          </button>
        )}
      </div>
      <div className="find-field">
        <Search />
        <input
          type="search"
          aria-label="搜索待选文献"
          placeholder={isFolder ? "查找文件夹" : "搜索标题、作者、文件夹或 DOI"}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(60);
          }}
        />
      </div>
      {isFolder && (
        <div className="scope-note">
          包含子文件夹中现有的{citations ? "文献" : "本地 PDF"}
          ，可在「已选」里逐篇调整。
        </div>
      )}
      <section key={tab + query}>
        {isFolder
          ? folders.slice(0, limit).map(([path, group]) => {
              const marked = group.filter((id) => picked.has(id)).length;
              const checked = marked === group.length;
              return (
                <button
                  key={path}
                  className="scope-folder"
                  aria-label={path}
                  aria-pressed={checked}
                  disabled={
                    ids.length + group.length - marked > max && !checked
                  }
                  onClick={() => setIds(toggleGroup(ids, group))}
                >
                  <Folder />
                  <span>{path}</span>
                  <small>
                    {marked && !checked ? marked + " / " : ""}
                    {group.length} 篇
                  </small>
                  <i>{checked ? <Check /> : marked > 0 ? <Minus /> : null}</i>
                </button>
              );
            })
          : matches.slice(0, limit).map((p) => {
              const checked = picked.has(p.id);
              const ref = p.availability === "reference";
              const disabled =
                !checked && ((!citations && ref) || ids.length >= max);
              return (
                <label key={p.id} aria-disabled={disabled}>
                  <input
                    aria-label={p.title}
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => setIds(toggleGroup(ids, [p.id]))}
                  />
                  <span>
                    {p.title}
                    <small>
                      {[
                        ref && "仅书目",
                        p.folder,
                        p.venue === p.folder ? "" : p.venue,
                        p.year,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                </label>
              );
            })}
        {count > limit && (
          <button onClick={() => setLimit(limit + 100)}>显示更多</button>
        )}
        {!count && (
          <p>
            {tab === "已选" && !ids.length
              ? "尚未选择文献"
              : isFolder
                ? "没有匹配的文件夹"
                : papers.length
                  ? "未找到匹配文献"
                  : "请先在文献库中导入 PDF。"}
          </p>
        )}
      </section>
      <footer>
        <small aria-live="polite">
          已选 {ids.length} 篇
          {scope === "notes"
            ? " · 最多 6 篇"
            : scope === "compare" && ids.length < 2
              ? " · 少于 2 篇将切回问答"
              : ""}
        </small>
        {!!ids.length && <button onClick={() => setIds([])}>清空</button>}
        <button
          className="primary"
          disabled={ids.length > max}
          onClick={() => apply(ids)}
        >
          完成
        </button>
      </footer>
    </Dialog>
  );
}
