export type Region = [number, number, number, number, number, number];
let worker: Worker | undefined;
let sequence = 0;
const requests = new Map<number, (regions: Region[]) => void>();

function resetWorker() {
  worker?.terminate();
  worker = undefined;
  for (const finish of requests.values()) finish([]);
}

function layoutWorker() {
  if (!worker) {
    const active = new Worker("/reader-layout-worker.js");
    active.onmessage = ({ data }) => {
      if (data.error) console.warn("PDF layout:", data.error);
      requests.get(data.id)?.(data.regions ?? []);
    };
    active.onerror = active.onmessageerror = () => {
      if (worker === active) resetWorker();
    };
    worker = active;
  }
  return worker;
}

// Region detection is optional. An unavailable or stuck model should never
// block text selection, and closing one document must not cancel other readers.
export async function detectRegions(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
): Promise<Region[]> {
  signal.throwIfAborted();
  try {
    const active = layoutWorker();
    const thumb = document.createElement("canvas");
    thumb.width = thumb.height = 480;
    const ctx = thumb.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 480, 480);
    ctx.drawImage(canvas, 0, 0, 480, 480);
    const rgba = ctx.getImageData(0, 0, 480, 480).data;
    const id = ++sequence;
    return new Promise<Region[]>((resolve) => {
      const cancel = () => finish([]);
      const timer = setTimeout(resetWorker, 30000);
      function finish(regions: Region[]) {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        requests.delete(id);
        resolve(regions);
      }
      requests.set(id, finish);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        active.postMessage({ id, rgba }, [rgba.buffer]);
      } catch {
        cancel();
      }
    });
  } catch {
    return [];
  }
}

export function loadRegionIndex(
  pdfUrl: string,
  signal: AbortSignal,
): Promise<Region[][] | null> {
  const m = /^\/local-library\/papers\/(\d+)\.pdf$/.exec(pdfUrl);
  if (!m) return Promise.resolve(null);
  return fetch("/local-library/layout-v1/" + m[1] + ".json", { signal })
    .then((r) => (r.ok ? (r.json() as Promise<Region[][]>) : null))
    .catch(() => null);
}
