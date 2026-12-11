import { env } from "cloudflare:workers";
import Desk from "./desk/Desk";
import CatalogDesk from "./desk/CatalogDesk";
import type { Catalog } from "./desk/data";

export const dynamic = "force-dynamic";

async function prefetchCatalog(
  serviceUrl: string,
  token: string,
): Promise<Catalog | undefined> {
  try {
    const res = await fetch(serviceUrl + "/catalog", {
      headers: { "X-Reader-Token": token },
      cache: "no-store",
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as Catalog;
    if (Array.isArray(data?.papers) && Array.isArray(data?.folders)) {
      return data;
    }
  } catch {
    // Fall back to client-side skeleton + retry if backend is still warming up.
  }
  return undefined;
}

export default async function Home() {
  if (env.READER_SERVICE_URL && env.READER_SERVICE_TOKEN) {
    const initialCatalog = await prefetchCatalog(
      env.READER_SERVICE_URL,
      env.READER_SERVICE_TOKEN,
    );
    return <CatalogDesk initialCatalog={initialCatalog} />;
  }
  if (!env.LOCAL_ASSETS) return <Desk />;
  const asset = await env.LOCAL_ASSETS.fetch(
    "https://local-reader.invalid/local-library/catalog.json",
  );
  if (asset.status === 404) return <Desk />;
  if (!asset.ok) throw new Error("本机文献索引读取失败。");
  return <Desk catalog={await asset.json<Catalog>()} />;
}
