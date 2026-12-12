import { build } from "vite";
import react from "@vitejs/plugin-react";
import { cp } from "node:fs/promises";
import { resolve } from "node:path";
import "./pdf-assets.mjs";

const root = resolve("desktop/web");
const outDir = resolve("desktop/build/client");
await build({
  root,
  configFile: false,
  publicDir: false,
  plugins: [react()],
  resolve: { alias: { "next/image": resolve(root, "image.tsx") } },
  build: { outDir, emptyOutDir: true, target: "safari16.4" },
});

// Explicit allowlist: never copy a developer's local-library into the app.
for (const file of [
  "pdfjs",
  "reader-layout-worker.js",
  "art",
  "papers",
  "favicon.svg",
  "folio-logo.svg",
])
  await cp(resolve("public", file), resolve(outDir, file), { recursive: true });
