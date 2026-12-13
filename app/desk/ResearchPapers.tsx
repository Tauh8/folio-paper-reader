"use client";
import { useState } from "react";
import { Search, X } from "lucide-react";
import type { Paper } from "./data";
import { Dialog } from "./Dialogs";
import { matchPapers, maxPapers, type Scope } from "./researchScope";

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
  const [limit, setLimit] = useState(50);
  // Pin the original selection without shuffling rows as the user checks boxes.
  const original = new Set(selected.map((p) => p.id));
  const picked = new Set(ids);
  const matches = matchPapers(
    [...selected, ...papers.filter((p) => !original.has(p.id))],
    query,
  );
  const citations = scope === "citations";
  return (
    <Dialog className="studio research-picker" title="选择文献" onClose={close}>
      <header>
        <h2>选择文献</h2>
        <button aria-label="取消选择" onClick={close}>
          <X />
        </button>
      </header>
      <div className="find-field">
        <Search />
        <input
          type="search"
          aria-label="搜索待选文献"
          placeholder="搜索标题、作者、文件夹或 DOI"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(50);
          }}
        />
      </div>
      <section key={query}>
        {matches.slice(0, limit).map((p) => {
          const checked = picked.has(p.id);
          const ref = p.availability === "reference";
          const disabled =
            !citations && !checked && (ref || ids.length >= maxPapers);
          return (
            <label key={p.id} aria-disabled={disabled}>
              <input
                aria-label={p.title}
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={() =>
                  setIds(
                    checked ? ids.filter((id) => id !== p.id) : [...ids, p.id],
                  )
                }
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
        {matches.length > limit && (
          <button onClick={() => setLimit(limit + 50)}>显示更多文献</button>
        )}
        {!matches.length && (
          <p>{papers.length ? "未找到匹配文献" : "请先在文献库中导入 PDF。"}</p>
        )}
      </section>
      <footer>
        <small aria-live="polite">
          已选 {ids.length} 篇
          {!citations &&
            ` · ${scope === "compare" ? "至少 2 篇，" : ""}最多 ${maxPapers} 篇本地 PDF`}
        </small>
        {ids.length > 0 && <button onClick={() => setIds([])}>清空</button>}
        <button className="primary" onClick={() => apply(ids)}>
          完成
        </button>
      </footer>
    </Dialog>
  );
}
