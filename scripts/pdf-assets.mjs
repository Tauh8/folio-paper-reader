import { cp, mkdir } from "node:fs/promises";
const from = new URL("../node_modules/pdfjs-dist/", import.meta.url);
const to = new URL("../public/pdfjs/", import.meta.url);
await mkdir(to, { recursive: true });
for (const file of [
  "cmaps",
  "standard_fonts",
  "wasm",
  "build/pdf.worker.min.mjs",
  "LICENSE",
]) {
  await cp(new URL(file, from), new URL(file.split("/").pop(), to), {
    recursive: true,
  });
}

const layoutDir = new URL("../public/pdfjs/layout/", import.meta.url);
const ort = new URL("../node_modules/onnxruntime-web/", import.meta.url);
await mkdir(layoutDir, { recursive: true });
for (const name of [
  "ort.wasm.min.js",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
]) {
  await cp(new URL("dist/" + name, ort), new URL(name, layoutDir));
}
await cp(
  new URL("../vendor/layout/pp_doclayout_s.onnx", import.meta.url),
  new URL("pp_doclayout_s.onnx", layoutDir),
);
await cp(
  new URL("../vendor/layout/LICENSE-onnxruntime", import.meta.url),
  new URL("LICENSE-onnxruntime", layoutDir),
);

await cp(
  new URL("../vendor/layout/LICENSE", import.meta.url),
  new URL("LICENSE-PP-DocLayout", layoutDir),
);

await cp(
  new URL("../vendor/layout/ThirdPartyNotices-onnxruntime.txt", import.meta.url),
  new URL("ThirdPartyNotices-onnxruntime.txt", layoutDir),
);
await cp(
  new URL("../node_modules/elkjs/LICENSE.md", import.meta.url),
  new URL("LICENSE-elkjs.md", to),
);
