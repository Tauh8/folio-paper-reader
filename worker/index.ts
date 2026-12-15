import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";

const worker = {
  async fetch(
    request: Request,
    env: Cloudflare.Env,
    ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>,
  ) {
    const url = new URL(request.url);
    const original = /^\/local-library\/papers\/(\d+)\.pdf$/.exec(url.pathname);
    if (
      original &&
      env.READER_SERVICE_URL &&
      ["HEAD", "GET"].includes(request.method)
    )
      url.pathname = "/api/library/papers/xlj-" + original[1] + "/file";
    if (url.pathname.startsWith("/api/library/")) {
      const path = url.pathname.slice("/api/library".length);
      const readCatalog = path === "/catalog" && request.method === "GET";
      const ocrRoute =
        request.method === "POST" &&
        /^\/papers\/[\w-]+\/ocr\/[1-9]\d*$/.test(path);
      const roadmapRoute =
        request.method === "POST" &&
        /^\/roadmap(?:\/[\w-]+\/stop)?$/.test(path);
      const skillRoute =
        (request.method === "GET" &&
          /^\/skill\/(?:info|package|folders|papers)$/.test(path)) ||
        (request.method === "POST" &&
          /^\/skill\/(?:install|folders|papers\/(?:import-url|import-local|batch-organize))$/.test(
            path,
          )) ||
        (request.method === "PATCH" && /^\/skill\/papers\/[\w-]+$/.test(path));
      if (
        !readCatalog &&
        !ocrRoute &&
        !roadmapRoute &&
        !skillRoute &&
        !/^\/papers\/[\w-]+\/(?:file|location|import|chat(?:\/[\w-]+(?:\/stop)?)?|marks(?:\/[\w-]+)?|desktop\/(?:open|source|reveal))$/.test(
          path,
        )
      )
        return new Response(null, { status: 404 });
      if (!env.READER_SERVICE_URL || !env.READER_SERVICE_TOKEN)
        return Response.json(
          { error: "此部署尚未启用文献服务" },
          { status: 503 },
        );
      const write = !["GET", "HEAD"].includes(request.method);
      if (
        write &&
        (request.headers.get("X-Reader-Action") !== "1" ||
          (request.headers.has("Origin") &&
            request.headers.get("Origin") !== url.origin))
      )
        return new Response(null, { status: 403 });
      const headers = new Headers({
        "X-Reader-Token": env.READER_SERVICE_TOKEN,
      });
      if (write) headers.set("X-Reader-Action", "1");
      for (const key of ["Content-Type", "Range", "If-Range"]) {
        const value = request.headers.get(key);
        if (value) headers.set(key, value);
      }
      try {
        const res = await fetch(env.READER_SERVICE_URL + path + url.search, {
          method: request.method,
          headers,
          body: write ? request.body : undefined,
          signal: request.signal,
          redirect: "manual",
        });
        if (readCatalog && !res.ok && env.LOCAL_ASSETS) {
          const fallback = await env.LOCAL_ASSETS.fetch(
            "https://local-reader.invalid/local-library/catalog.json",
          );
          if (fallback.ok) return fallback;
        }
        const out = new Response(res.body, res);
        out.headers.set("Cache-Control", "private, no-store, no-transform");
        return out;
      } catch {
        return Response.json(
          { error: "文献服务暂时无法连接" },
          { status: 503 },
        );
      }
    }
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt)
            return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return {
              status: "request_context_expired",
              message: "This request has expired. Please try again.",
            };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, () =>
      handler.fetch(request, env, ctx),
    );
  },
};

export default worker;
