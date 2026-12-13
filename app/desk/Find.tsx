"use client";
import { useEffect, useRef, useState } from "react";
import {
  FileSearch,
  Search,
  ArrowUpRight,
  LoaderCircle,
  X,
} from "lucide-react";
import type { Paper } from "./data";
import { Dialog } from "./Dialogs";
import { localApi } from "./workspace";
import type { Rect } from "./selection";

export type Destination = { id: string; page: number; rects: Rect[] };
type Hit = { id: string; page: number; excerpt: string; matches: number };
type Results = {
  total: number;
  indexed: number;
  todo: string[];
  missing: number;
  hits: Hit[];
};
export async function locate(
  id: string,
  page: number,
  query: string,
  unique = false,
) {
  return localApi<Destination>("search", {
    op: "locate",
    id,
    page,
    query,
    unique,
  });
}

export default function Find({
  papers,
  paper,
  close,
  jump,
}: {
  papers: Paper[];
  paper?: Paper;
  close: () => void;
  jump: (d: Destination) => void;
}) {
  const [scope] = useState(
    () =>
      new Map(
        (paper
          ? [paper]
          : papers.filter((p) => p.availability !== "reference")
        ).map((p) => [p.id, p]),
      ),
  );
  const [ids] = useState(() => [...scope.keys()]);
  const [query, setQuery] = useState(""),
    [result, setResult] = useState<Results>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(""),
    [offset, setOffset] = useState(0),
    [revision, refresh] = useState(0);
  const [building, setBuilding] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    const ac = new AbortController();
    const timer = setTimeout(
      () => {
        setBusy(true);
        setError("");
        void localApi<Results>(
          "search",
          { op: "find", ids, query, offset },
          ac.signal,
        )
          .then((data) => {
            if (!ac.signal.aborted) setResult(data);
          })
          .catch((e) => {
            if (!ac.signal.aborted) setError(e.message);
          })
          .finally(() => {
            if (!ac.signal.aborted) setBusy(false);
          });
      },
      query ? 190 : 0,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [query, ids, offset, revision]);

  async function build(todo: string[]) {
    if (controller.current) return;
    const ac = new AbortController();
    controller.current = ac;
    setBuilding(true);
    let i = 0,
      failures = 0;
    try {
      for (const id of todo) {
        try {
          let done = false;
          while (!ac.signal.aborted && !done) {
            const response = await localApi<{
              done: boolean;
              page: number;
              total: number;
            }>("search", { op: "index", id }, ac.signal);
            done = response.done;
            if (!ac.signal.aborted)
              setProgress(
                paper
                  ? "正在索引第 " +
                      (response.page || response.total) +
                      " / " +
                      response.total +
                      " 页"
                  : "正在索引 " +
                      (ids.length - todo.length + i + 1) +
                      " / " +
                      ids.length +
                      " 篇",
              );
          }
        } catch {
          if (!ac.signal.aborted) failures++;
        }
        if (ac.signal.aborted) break;
        if (++i % 20 === 0) refresh((x) => x + 1);
      }
    } finally {
      if (alive.current) {
        setProgress(
          failures ? failures + " 篇未能建立索引，请检查文件是否可读" : "",
        );
        refresh((n) => n + 1);
      }
      controller.current = null;
      if (alive.current) setBuilding(false);
    }
  }
  const auto = useRef(false);
  useEffect(() => {
    if (paper && result?.todo.length && !auto.current) {
      auto.current = true;
      void build(result.todo);
    }
  });
  async function reveal(hit: Hit) {
    try {
      const d = await locate(hit.id, hit.page, query);
      if (alive.current) jump(d);
    } catch {
      if (alive.current) setError("原文已变化或无法定位，请重新检索。");
    }
  }
  return (
    <Dialog
      title={paper ? "文内查找" : "全文检索"}
      className="studio finder"
      onClose={close}
    >
      <header>
        <FileSearch />
        <h2>{paper ? "文内查找" : "全文检索"}</h2>
        <button onClick={close} aria-label="关闭">
          <X />
        </button>
      </header>
      <section>
        <div className="find-field">
          <Search />
          <input
            type="search"
            autoFocus
            aria-label="搜索正文"
            placeholder={
              paper ? "输入关键词，按回车跳到首个结果" : "搜索本机 PDF 正文…"
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
              setResult(undefined);
            }}
            onKeyDown={(e) => {
              if (
                !e.nativeEvent.isComposing &&
                e.key === "Enter" &&
                result?.hits[0]
              )
                void reveal(result.hits[0]);
            }}
          />
          {busy && <LoaderCircle className="spin" />}
        </div>
        <div className="studio-row">
          <p role="status">
            {progress ||
              (result
                ? (paper
                    ? paper.title
                    : "已索引 " + result.indexed + " / " + ids.length + " 篇") +
                  (result.missing
                    ? " · " + result.missing + " 份文件不可用"
                    : "")
                : "正在读取本地索引…")}
          </p>
          {building ? (
            <button onClick={() => controller.current?.abort()}>暂停</button>
          ) : (
            !!result?.todo.length && (
              <button
                className="primary"
                onClick={() => {
                  setProgress("正在更新本地索引…");
                  void build(result.todo);
                }}
              >
                {result.indexed ? "更新索引" : "建立索引"}
              </button>
            )
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {!query && (
          <p>
            {paper
              ? "查找会合并换行断词并忽略大小写。"
              : "首次检索请建立本地索引。可随时暂停，关闭后保留进度。仅索引带文字层的 PDF。"}
          </p>
        )}
        {query && result && (
          <p>
            匹配 {result.total} 页
            {result.todo.length ? " · 当前仅显示已索引文献" : ""}
          </p>
        )}
        {result?.hits.map((h) => (
          <button
            className="hit"
            key={h.id + "." + h.page}
            onClick={() => void reveal(h)}
          >
            <span>
              <strong>
                {paper ? "第 " + h.page + " 页" : scope.get(h.id)?.title}
              </strong>
              <small>
                {!paper && "第 " + h.page + " 页 · "}
                {h.matches} 处匹配
              </small>
              {h.excerpt}
            </span>
            <ArrowUpRight />
          </button>
        ))}
      </section>
      {!!result && result.total > 80 && (
        <footer>
          <button disabled={!offset} onClick={() => setOffset(offset - 80)}>
            上一组
          </button>
          {offset + 1} – {Math.min(offset + 80, result.total)}
          <button
            disabled={offset + 80 >= result.total}
            onClick={() => setOffset(offset + 80)}
          >
            下一组
          </button>
        </footer>
      )}
    </Dialog>
  );
}

// PDF.js replaces page children on zoom. Reattach the transient layer in
// document coordinates. Search never creates a PDF annotation or a DOM Range.
export function useDestination(
  destination: Destination | undefined,
  ready: boolean,
  move: (page: number, y: number) => void,
) {
  const latest = useRef(move);
  useEffect(() => {
    latest.current = move;
  });
  useEffect(() => {
    if (!ready || !destination) return;
    const { page, rects } = destination;
    const host = document.querySelector(".reader .continuous");
    if (!host) return;
    const layer = document.createElement("div");
    layer.className = "found-text";
    layer.setAttribute("aria-hidden", "true");
    for (const [x, y, r, b] of rects) {
      const box = document.createElement("i");
      Object.assign(box.style, {
        left: x * 100 + "%",
        top: y * 100 + "%",
        width: (r - x) * 100 + "%",
        height: (b - y) * 100 + "%",
      });
      layer.appendChild(box);
    }
    let moved = false;
    function paint() {
      const target = host?.querySelector(
        '.page[data-page-number="' + page + '"]',
      );
      if (!target) return;
      if (!moved) {
        moved = true;
        latest.current(page, rects[0]?.[1] ?? 0);
      }
      if (layer.parentNode !== target) target.appendChild(layer);
    }
    const observer = new MutationObserver(paint);
    observer.observe(host, { subtree: true, childList: true });
    paint();
    const clean = () => {
      observer.disconnect();
      layer.remove();
    };
    const timer = setTimeout(clean, 18000);
    host.addEventListener("pointerdown", clean, { once: true });
    return () => {
      clean();
      clearTimeout(timer);
      host.removeEventListener("pointerdown", clean);
    };
  }, [destination, ready]);
}
