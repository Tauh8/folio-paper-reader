"use client";
import { useMemo, useState } from "react";
import {
  BookOpen,
  GraduationCap,
  Link2,
  Plus,
  Search,
  Tag,
  Unlink,
  X,
} from "lucide-react";
import type { LibraryState, Paper, ReadingStatus } from "./data";
import { Dialog } from "./Dialogs";
import {
  READING_STATUS_LABELS,
  addPaperTags,
  allTagsWithCounts,
  effectiveReadingStatus,
  linkPapers,
  paperTags,
  relatedPaperIds,
  removePaperTag,
  setPaperRemark,
  setReadingStatus,
  tagColor,
  unlinkPapers,
} from "./libraryMeta";
import {
  formatScholarBadges,
  type ScholarMetricKey,
  type ScholarRankRecord,
} from "./easyscholar";

export function PaperRelationMetaSection({
  paper,
  papers,
  state,
  titles,
  scholarRecord,
  scholarMetrics,
  scholarConfigured,
  onUpdateLibrary,
  onOpenPaper,
  onOpenScholarSettings,
  compact = false,
}: {
  paper: Paper;
  papers: Paper[];
  state: LibraryState;
  titles?: Record<string, string>;
  scholarRecord?: ScholarRankRecord;
  scholarMetrics?: ScholarMetricKey[];
  scholarConfigured?: boolean;
  onUpdateLibrary: (fn: (s: LibraryState) => LibraryState) => void;
  onOpenPaper?: (paper: Paper) => void;
  onOpenScholarSettings?: () => void;
  compact?: boolean;
}) {
  const [tagInput, setTagInput] = useState("");
  const [linkQuery, setLinkQuery] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);

  const tags = paperTags(state, paper.id);
  const allTags = useMemo(
    () => allTagsWithCounts(state, papers),
    [state, papers],
  );
  const suggestedTags = useMemo(
    () => allTags.filter((t) => !tags.includes(t.name)).slice(0, 8),
    [allTags, tags],
  );
  const status = effectiveReadingStatus(state, paper.id);
  const remark = state.remarks?.[paper.id] ?? "";
  const validIds = useMemo(() => new Set(papers.map((p) => p.id)), [papers]);
  const linkedIds = useMemo(
    () => relatedPaperIds(state, paper.id, validIds),
    [state, paper.id, validIds],
  );
  const byId = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);
  const linkedPapers = linkedIds
    .map((id) => byId.get(id))
    .filter((p): p is Paper => !!p);

  const linkCandidates = useMemo(() => {
    if (!linkOpen) return [];
    const q = linkQuery.trim().toLowerCase();
    const exclude = new Set([paper.id, ...linkedIds]);
    return papers
      .filter((p) => {
        if (exclude.has(p.id)) return false;
        if (!q) return true;
        return [
          p.title,
          titles?.[p.id] || p.translatedTitle || "",
          p.authors,
          p.venue,
          p.year,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      })
      .slice(0, 10);
  }, [linkOpen, linkQuery, paper.id, linkedIds, papers, titles]);

  const badges = useMemo(
    () => formatScholarBadges(scholarRecord, scholarMetrics),
    [scholarRecord, scholarMetrics],
  );

  function commitTag(raw?: string) {
    const val = (raw ?? tagInput).trim();
    if (!val) return;
    const parts = val.split(/[,，;；]+/).filter(Boolean);
    onUpdateLibrary((s) => addPaperTags(s, [paper.id], parts));
    setTagInput("");
  }

  return (
    <div className={"paper-meta-ext" + (compact ? " is-compact" : "")}>
      {/* Reading status */}
      <div className="pme-block">
        <div className="pme-label">阅读状态</div>
        <div className="pme-status-group" role="group" aria-label="阅读状态">
          {(["unread", "reading", "done"] as ReadingStatus[]).map((st) => (
            <button
              key={st}
              type="button"
              className={
                `pme-status-btn is-${st}` + (status === st ? " active" : "")
              }
              aria-pressed={status === st}
              onClick={() =>
                onUpdateLibrary((s) => setReadingStatus(s, [paper.id], st))
              }
            >
              {READING_STATUS_LABELS[st]}
            </button>
          ))}
        </div>
      </div>

      {/* EasyScholar metrics */}
      <div className="pme-block">
        <div className="pme-label-row">
          <span className="pme-label">
            <GraduationCap size={13} />
            期刊与会议指标
          </span>
          {onOpenScholarSettings && (
            <button
              type="button"
              className="pme-link-btn"
              onClick={onOpenScholarSettings}
            >
              {scholarConfigured ? "设置" : "配置 EasyScholar"}
            </button>
          )}
        </div>
        {badges.length > 0 ? (
          <div className="scholar-badge-row">
            {badges.map((b) => (
              <span key={b.key} className={`scholar-pill tone-${b.tone}`}>
                {b.label}
              </span>
            ))}
          </div>
        ) : (
          <p className="pme-hint">
            {scholarConfigured
              ? paper.venue
                ? `暂未检索到「${paper.venue}」的期刊指标`
                : "论文未填写出处/期刊信息"
              : "配置 EasyScholar SecretKey 后可自动展示 CCF、中科院分区与影响因子"}
          </p>
        )}
      </div>

      {/* Tags */}
      <div className="pme-block">
        <div className="pme-label">
          <Tag size={13} />
          标签
        </div>
        <div className="pme-tags-wrap">
          {tags.map((t) => {
            const color = tagColor(state, t);
            return (
              <span
                key={t}
                className="paper-tag-chip"
                style={{ "--tag-color": color } as React.CSSProperties}
              >
                <i />
                <span>{t}</span>
                <button
                  type="button"
                  aria-label={`移除标签 ${t}`}
                  onClick={() =>
                    onUpdateLibrary((s) => removePaperTag(s, [paper.id], t))
                  }
                >
                  <X size={11} />
                </button>
              </span>
            );
          })}
          <form
            className="pme-tag-form"
            onSubmit={(e) => {
              e.preventDefault();
              commitTag();
            }}
          >
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="输入标签回车…"
              aria-label="添加标签"
            />
            {tagInput.trim() && (
              <button type="submit" title="添加标签">
                <Plus size={12} />
              </button>
            )}
          </form>
        </div>
        {suggestedTags.length > 0 && (
          <div className="pme-tag-suggest">
            {suggestedTags.map((t) => (
              <button
                key={t.name}
                type="button"
                className="pme-tag-suggest-btn"
                onClick={() => commitTag(t.name)}
              >
                + {t.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bidirectional Related Papers */}
      <div className="pme-block">
        <div className="pme-label-row">
          <span className="pme-label">
            <Link2 size={13} />
            手动关联文献 ({linkedPapers.length})
          </span>
          <button
            type="button"
            className="pme-link-btn"
            onClick={() => setLinkOpen((v) => !v)}
          >
            {linkOpen ? "收起" : "+ 关联论文"}
          </button>
        </div>
        {linkOpen && (
          <div className="pme-link-picker">
            <label className="pme-link-search">
              <Search size={13} />
              <input
                value={linkQuery}
                onChange={(e) => setLinkQuery(e.target.value)}
                placeholder="搜索库中论文标题、作者或出处…"
                autoFocus
              />
            </label>
            <div className="pme-link-candidates">
              {linkCandidates.length > 0 ? (
                linkCandidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    className="pme-link-cand"
                    onClick={() => {
                      onUpdateLibrary((s) => linkPapers(s, paper.id, cand.id));
                      setLinkQuery("");
                    }}
                  >
                    <span>
                      <strong>{cand.title}</strong>
                      <small>
                        {[cand.venue, cand.year || ""]
                          .filter(Boolean)
                          .join(" · ") ||
                          cand.folder ||
                          "未分类"}
                      </small>
                    </span>
                    <Plus size={13} />
                  </button>
                ))
              ) : (
                <p className="pme-hint">没有可关联的其他文献</p>
              )}
            </div>
          </div>
        )}
        {linkedPapers.length > 0 ? (
          <div className="pme-rel-list">
            {linkedPapers.map((rel) => (
              <div key={rel.id} className="pme-rel-row">
                <button
                  type="button"
                  className="pme-rel-open"
                  onClick={() => onOpenPaper?.(rel)}
                  title={rel.title}
                >
                  <BookOpen size={13} />
                  <span>
                    <strong>{rel.title}</strong>
                    <small>
                      {[rel.venue, rel.year || ""].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="pme-rel-unlink"
                  title="解除双向关联"
                  aria-label={`解除与 ${rel.title} 的关联`}
                  onClick={() =>
                    onUpdateLibrary((s) => unlinkPapers(s, paper.id, rel.id))
                  }
                >
                  <Unlink size={12} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          !linkOpen && (
            <p className="pme-hint">
              建立的关联为双向关系，将同步展示在文献关系图谱中。
            </p>
          )
        )}
      </div>

      {/* Remark / short note */}
      <div className="pme-block">
        <div className="pme-label">文献备注</div>
        <textarea
          className="pme-remark"
          rows={2}
          defaultValue={remark}
          key={paper.id + ":" + remark}
          placeholder="记录一句话核心结论、复现要点或待办（可在表格备注列查看）…"
          onBlur={(e) => {
            if (e.target.value.trim() !== remark) {
              onUpdateLibrary((s) =>
                setPaperRemark(s, paper.id, e.target.value),
              );
            }
          }}
        />
      </div>
    </div>
  );
}

export default function PaperInspectorDialog({
  paper,
  papers,
  state,
  titles,
  scholarRecord,
  scholarMetrics,
  scholarConfigured,
  onUpdateLibrary,
  onOpenPaper,
  onOpenScholarSettings,
  onClose,
}: {
  paper: Paper;
  papers: Paper[];
  state: LibraryState;
  titles?: Record<string, string>;
  scholarRecord?: ScholarRankRecord;
  scholarMetrics?: ScholarMetricKey[];
  scholarConfigured?: boolean;
  onUpdateLibrary: (fn: (s: LibraryState) => LibraryState) => void;
  onOpenPaper: (paper: Paper) => void;
  onOpenScholarSettings: () => void;
  onClose: () => void;
}) {
  const translated = titles?.[paper.id] || paper.translatedTitle || "";
  return (
    <Dialog
      className="paper-inspector-dialog"
      title="文献标签与关联"
      onClose={onClose}
    >
      <header className="pid-head">
        <div className="pid-title-wrap">
          <h2>{paper.title}</h2>
          {translated && <p className="pid-subtitle">{translated}</p>}
          <small>
            {[paper.authors, paper.venue, paper.year || ""]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      <div className="pid-body">
        <PaperRelationMetaSection
          paper={paper}
          papers={papers}
          state={state}
          titles={titles}
          scholarRecord={scholarRecord}
          scholarMetrics={scholarMetrics}
          scholarConfigured={scholarConfigured}
          onUpdateLibrary={onUpdateLibrary}
          onOpenPaper={(p) => {
            onClose();
            onOpenPaper(p);
          }}
          onOpenScholarSettings={() => {
            onClose();
            onOpenScholarSettings();
          }}
        />
      </div>
      <footer className="pid-foot">
        <button type="button" className="quiet-btn" onClick={onClose}>
          完成
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            onClose();
            onOpenPaper(paper);
          }}
        >
          <BookOpen size={14} />
          打开阅读
        </button>
      </footer>
    </Dialog>
  );
}
