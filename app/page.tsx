import { env } from "cloudflare:workers";
import Desk from "./desk/Desk";
import CatalogDesk from "./desk/CatalogDesk";
import type { Catalog } from "./desk/data";

export const dynamic = "force-dynamic";

export default async function Home() {
  if (env.READER_SERVICE_URL && env.READER_SERVICE_TOKEN)
    return <CatalogDesk />;
  if (!env.LOCAL_ASSETS) return <Desk />;
  const asset = await env.LOCAL_ASSETS.fetch(
    "https://local-reader.invalid/local-library/catalog.json",
  );
  if (asset.status === 404) return <Desk />;
  if (!asset.ok) throw new Error("本机文献索引读取失败。");
  return <Desk catalog={await asset.json<Catalog>()} />;
}
