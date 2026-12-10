// Minimal Node.js ESM loader hook that satisfies `import { env } from "cloudflare:workers"`
// when running Folio's vinext production bundle directly on Node.js without Wrangler/workerd.

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") {
    return {
      shortCircuit: true,
      url: "folio-shim:cloudflare-workers",
    };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === "folio-shim:cloudflare-workers") {
    return {
      shortCircuit: true,
      format: "module",
      source: "export const env = globalThis.__FOLIO_WORKER_ENV__ || process.env;\n",
    };
  }
  return nextLoad(url, context);
}
