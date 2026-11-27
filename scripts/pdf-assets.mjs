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
