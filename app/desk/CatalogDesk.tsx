"use client";
import { useCallback, useEffect, useState } from "react";
import Desk from "./Desk";
import type { Catalog } from "./data";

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

export default function CatalogDesk() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const refreshCatalog = useCallback(async () => {
    const data = await fetchCatalog();
    setCatalog(data);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const data = await fetchCatalog(controller.signal);
      if (!controller.signal.aborted) setCatalog(data);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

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
    <main
      className="grid min-h-screen place-content-center gap-3 text-center"
      aria-busy={!failed}
    >
      <p role="status">{failed ? "暂时无法读取文献库。" : "正在打开文献库…"}</p>
      {failed && (
        <button
          className="underline"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          重新加载
        </button>
      )}
    </main>
  );
}
