"use client";
import { useEffect, useState } from "react";
import Desk from "./Desk";
import type { Catalog } from "./data";

export default function CatalogDesk() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch("/api/library/catalog", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("catalog");
      const data: Catalog = await response.json();
      if (!Array.isArray(data?.papers) || !Array.isArray(data?.folders))
        throw new Error("catalog");
      if (!controller.signal.aborted) setCatalog(data);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  if (catalog) return <Desk catalog={catalog} />;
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
