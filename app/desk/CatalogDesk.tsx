"use client";
import { useCallback, useEffect, useState } from "react";
import Desk from "./Desk";
import type { Catalog } from "./data";
import {
  handleTitlebarDoubleClick,
  handleTitlebarMouseDown,
} from "../../lib/desktop-bridge";

const RETRY_DELAYS_MS = [250, 400, 600, 800, 1000, 1200, 1500, 1500, 1500];

async function fetchCatalog(signal?: AbortSignal): Promise<Catalog> {
  const response = await fetch("/api/library/catalog", {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("catalog");
  const data: Catalog = await response.json();
  if (!Array.isArray(data?.papers) || !Array.isArray(data?.folders))
    throw new Error("catalog");
  return data;
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

function FolioEmblem() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="3 1 59 61"
      aria-hidden="true"
    >
      <path
        fill="#125548"
        d="M7.5 17.9C9.4 11.1 21.4 11.6 30 10.6C41 9.4 50.6 7.7 57.7 4.8L50.3 21.4C48.6 25.2 46.8 26.7 40 27.2C31.9 27.8 22 28.1 17 30.4V35.7C19.6 32.2 22.9 32 28.1 31.9C34.2 31.8 40 32.3 44.9 31.2L41.2 38.1C39.5 41 38.4 41.7 35.8 41.9C30.1 42.2 25.5 42.9 22.4 43.9V58.6H12C9.6 58.6 7.5 57.2 7.5 55.4Z"
      />
      <path
        fill="#509576"
        d="M17 30.4C23.5 23.2 47.2 22.6 54.8 11.3L50.3 21.4C48.6 25.2 46.8 26.7 40 27.2C31.9 27.8 22 28.1 17 30.4ZM17 46.6C17.4 42.6 20.4 40.8 25.1 41C28.1 41.1 32.2 41.3 35.8 41.9C28.1 42.4 21.9 43.2 17 46.6Z"
      />
    </svg>
  );
}

export default function CatalogDesk({
  initialCatalog,
}: {
  initialCatalog?: Catalog;
}) {
  const [catalog, setCatalog] = useState<Catalog | undefined>(initialCatalog);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const refreshCatalog = useCallback(async () => {
    const data = await fetchCatalog();
    setCatalog(data);
  }, []);

  useEffect(() => {
    if (catalog) return;
    const controller = new AbortController();
    async function loadWithRetry() {
      for (let i = 0; i <= RETRY_DELAYS_MS.length; i += 1) {
        try {
          const data = await fetchCatalog(controller.signal);
          if (!controller.signal.aborted) setCatalog(data);
          return;
        } catch {
          if (controller.signal.aborted) return;
          if (i < RETRY_DELAYS_MS.length) {
            await wait(RETRY_DELAYS_MS[i], controller.signal);
          }
        }
      }
      if (!controller.signal.aborted) setFailed(true);
    }
    void loadWithRetry().catch(() => {});
    return () => controller.abort();
  }, [attempt, catalog]);

  // Auto-sync when returning to Folio after an external AI Skill imports or organizes papers
  useEffect(() => {
    if (!catalog) return;
    function onFocus() {
      void fetchCatalog()
        .then((data) => setCatalog(data))
        .catch(() => {});
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [catalog]);

  if (catalog) {
    return <Desk catalog={catalog} onRefreshCatalog={refreshCatalog} />;
  }

  return (
    <div className="catalog-boot" aria-busy={!failed}>
      <header
        className="catalog-boot-header"
        onMouseDown={handleTitlebarMouseDown}
        onDoubleClick={handleTitlebarDoubleClick}
      >
        <div className="catalog-boot-brand">
          <FolioEmblem />
          <span>Folio</span>
        </div>
        <div className="catalog-sk pill" style={{ width: 22, height: 22 }} />
      </header>

      {failed ? (
        <main className="catalog-boot-error">
          <div className="catalog-boot-error-card" role="status">
            <h2>暂时无法连接本地文献服务</h2>
            <p>后端服务可能仍在启动或意外退出，请重试连接。</p>
            <button
              type="button"
              className="catalog-boot-retry"
              onClick={() => {
                setFailed(false);
                setAttempt((n) => n + 1);
              }}
            >
              重新加载
            </button>
          </div>
        </main>
      ) : (
        <>
          <div className="catalog-boot-tabs">
            <div className="catalog-boot-tab" />
          </div>
          <div className="catalog-boot-body">
            <aside className="catalog-boot-sidebar">
              <div
                className="catalog-sk"
                style={{ width: 58, height: 11, margin: "2px 10px 4px" }}
              />
              <div className="catalog-boot-nav">
                <div
                  className="catalog-sk pill"
                  style={{ width: 15, height: 15 }}
                />
                <div className="catalog-sk" style={{ width: 72, height: 12 }} />
              </div>
              <div className="catalog-boot-nav active">
                <div
                  className="catalog-sk pill accent"
                  style={{ width: 15, height: 15 }}
                />
                <div
                  className="catalog-sk accent"
                  style={{ width: 82, height: 12 }}
                />
              </div>
              <div className="catalog-boot-nav">
                <div
                  className="catalog-sk pill"
                  style={{ width: 15, height: 15 }}
                />
                <div className="catalog-sk" style={{ width: 68, height: 12 }} />
              </div>
              <div className="catalog-boot-divider" />
              <div
                className="catalog-sk"
                style={{ width: 66, height: 11, margin: "4px 10px" }}
              />
              <div className="catalog-boot-nav">
                <div className="catalog-sk" style={{ width: 96, height: 12 }} />
              </div>
            </aside>

            <main className="catalog-boot-main">
              <div className="catalog-boot-toolbar">
                <div className="catalog-boot-group">
                  <div
                    className="catalog-sk pill accent"
                    style={{ width: 82, height: 34 }}
                  />
                  <div
                    className="catalog-sk pill"
                    style={{ width: 74, height: 34 }}
                  />
                  <div
                    className="catalog-sk pill"
                    style={{ width: 96, height: 34 }}
                  />
                </div>
                <div className="catalog-boot-group">
                  <div
                    className="catalog-sk pill"
                    style={{ width: 190, height: 34 }}
                  />
                  <div
                    className="catalog-sk pill"
                    style={{ width: 112, height: 34 }}
                  />
                  <div
                    className="catalog-sk pill"
                    style={{ width: 84, height: 34 }}
                  />
                </div>
              </div>

              <div className="catalog-sk" style={{ width: 74, height: 14 }} />

              <div className="catalog-boot-table">
                {[58, 48, 64, 52, 44].map((w, idx) => (
                  <div key={idx} className="catalog-boot-row">
                    <div
                      className="catalog-sk"
                      style={{ width: 28, height: 34, borderRadius: 6 }}
                    />
                    <div className="catalog-boot-row-text">
                      <div
                        className="catalog-sk"
                        style={{ width: `${w}%`, height: 13 }}
                      />
                      <div
                        className="catalog-sk"
                        style={{
                          width: `${Math.round(w * 0.58)}%`,
                          height: 10,
                        }}
                      />
                    </div>
                    <div
                      className="catalog-sk pill"
                      style={{ width: 52, height: 22 }}
                    />
                  </div>
                ))}
              </div>
            </main>
          </div>
          <div className="catalog-boot-toast" role="status">
            <span className="catalog-boot-spinner" aria-hidden="true" />
            <span>正在打开文献库…</span>
          </div>
        </>
      )}
    </div>
  );
}
