import { env } from "cloudflare:workers";

type Provider = {
  kind: "deepseek" | "custom";
  base: string;
  model: string;
  key: string;
};
const defaultBase = "https://api.deepseek.com";
export const cookieName = "whale_source";
export function defaults(): Provider {
  return {
    kind: "deepseek",
    base: defaultBase,
    model: "deepseek-flash",
    key: env.DEEPSEEK_API_KEY || "",
  };
}
const utf8 = new TextEncoder();
async function cipherKey() {
  const secret = defaults().key || env.READER_SERVICE_TOKEN;
  if (!secret) throw new Error("服务端尚未配置密钥。");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    utf8.encode("whale-source-v1\0" + secret),
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}
export async function seal(p: Provider) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await cipherKey(),
    utf8.encode(JSON.stringify(p)),
  );
  return encode(iv) + "." + encode(new Uint8Array(bytes));
}
export async function provider(req: Request): Promise<Provider> {
  const c = req.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((x) => x.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  if (!c) return defaults();
  try {
    const [iv, bytes] = c
      .split(".")
      .map((x) => Uint8Array.from(atob(x), (ch) => ch.charCodeAt(0)));
    const clear = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      await cipherKey(),
      bytes,
    );
    return JSON.parse(new TextDecoder().decode(clear));
  } catch {
    return defaults();
  }
}
export const safe = (p: Provider) => ({
  kind: p.kind,
  base: p.base,
  model: p.model,
  configured: !!p.key,
});
export function validBase(s: string) {
  const url = new URL(s);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== "443") ||
    !/^(?:[a-z\d-]+\.)+[a-z]{2,}$/i.test(url.hostname) ||
    /(?:^|\.)(?:localhost|internal|local|test|invalid)$/.test(url.hostname)
  )
    throw new Error("请输入公网 HTTPS 接口地址。");
  return url.origin + url.pathname.replace(/\/+$/, "");
}
