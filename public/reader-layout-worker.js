// Local PP-DocLayout-S inference for newly imported PDFs.
importScripts("/pdfjs/layout/ort.wasm.min.js");
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = "/pdfjs/layout/";
let session;
self.onmessage = async ({ data: { id, rgba } }) => {
  try {
    session ??= ort.InferenceSession.create(
      "/pdfjs/layout/pp_doclayout_s.onnx",
      { executionProviders: ["wasm"] },
    );
    const engine = await session;
    const size = 480 * 480;
    const input = new Float32Array(size * 3);
    const mean = [0.485, 0.456, 0.406],
      std = [0.229, 0.224, 0.225];
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < size; i++)
        input[c * size + i] = (rgba[4 * i + c] / 255 - mean[c]) / std[c];
    }
    const out = await engine.run({
      image: new ort.Tensor("float32", input, [1, 3, 480, 480]),
      scale_factor: new ort.Tensor("float32", new Float32Array([1, 1]), [1, 2]),
    });
    const values = out[engine.outputNames[0]].data;
    const count = Number(out[engine.outputNames[1]].data[0]);
    const regions = [];
    for (let n = 0; n < 6 * count; n += 6) {
      if (values[n + 1] >= 0.32)
        regions.push([
          values[n],
          values[n + 1],
          ...values.slice(n + 2, n + 6).map((v) => v / 480),
        ]);
    }
    for (const tensor of Object.values(out)) tensor.dispose();
    self.postMessage({ id, regions });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
