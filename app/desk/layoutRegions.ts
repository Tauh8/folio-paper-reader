export type Region = [number, number, number, number, number, number];
let worker: Worker | undefined;
let sequence = 0;
const requests = new Map<number, (regions: Region[]) => void>();

export function detectRegions(canvas: HTMLCanvasElement): Promise<Region[]> {
  if (!worker) {
    worker = new Worker("/reader-layout-worker.js");
    worker.onmessage = ({ data }) => {
      if (data.error) console.warn("PDF layout:", data.error);
      requests.get(data.id)?.(data.regions || []);
      requests.delete(data.id);
    };
    worker.onerror = () => {
      for (const resolve of requests.values()) resolve([]);
      requests.clear();
      worker?.terminate();
      worker = undefined;
    };
  }
  const thumb = document.createElement("canvas");
  thumb.width = thumb.height = 480;
  const ctx = thumb.getContext("2d")!;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 480, 480);
  ctx.drawImage(canvas, 0, 0, 480, 480);
  const rgba = ctx.getImageData(0, 0, 480, 480).data;
  const id = ++sequence;
  return new Promise((resolve) => {
    requests.set(id, resolve);
    worker!.postMessage({ id, rgba }, [rgba.buffer]);
  });
}

export function loadRegionIndex(pdfUrl: string): Promise<Region[][] | null> {
  const m = /^\/local-library\/papers\/(\d+)\.pdf$/.exec(pdfUrl);
  if (!m) return Promise.resolve(null);
  return fetch("/local-library/layout-v1/" + m[1] + ".json")
    .then((r) => (r.ok ? (r.json() as Promise<Region[][]>) : null))
    .catch(() => null);
}
