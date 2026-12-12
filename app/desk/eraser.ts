import type { Mark, Point, Segment, Gesture } from "./marks";
import type { Rect } from "./selection";

export type EraserMode = "partial" | "stroke" | "mark";
type Surface = { width: number; height: number };

// Clip each line against a disk in screen coordinates. Testing only the
// recorded samples misses crossings when the pen or the eraser moved fast.
function cut(
  pts: Point[],
  [x, y]: Point,
  radius: number,
  { width, height }: Surface,
) {
  const parts: Point[][] = [];
  let run: Point[] = [pts[0]],
    changed = false;
  function flush() {
    if (run.length > 1) parts.push(run);
    run = [];
  }
  for (let i = 1; i < pts.length; i++) {
    const [l, t] = pts[i - 1],
      [r, b] = pts[i];
    const dx = (r - l) * width,
      dy = (b - t) * height,
      ox = (l - x) * width,
      oy = (t - y) * height;
    const a = dx * dx + dy * dy,
      d = ox * dx + oy * dy,
      c = ox * ox + oy * oy - radius * radius;
    const delta = d * d - a * c;
    const lo = a ? Math.max(0, (-d - Math.sqrt(Math.max(0, delta))) / a) : 0;
    const hi = a ? Math.min(1, (-d + Math.sqrt(Math.max(0, delta))) / a) : 1;
    if (a ? delta <= 0 || lo >= hi : c > 0) {
      if (!run.length) run.push(pts[i - 1]);
      run.push(pts[i]);
      continue;
    }
    changed = true;
    if (lo > 0) run.push([l + (r - l) * lo, t + (b - t) * lo]);
    flush();
    if (hi < 1) run.push([l + (r - l) * hi, t + (b - t) * hi], pts[i]);
  }
  flush();
  return changed ? parts : null;
}
export function eraserGesture(
  marks: Mark[],
  page: number,
  surface: Surface,
  radius: number,
  mode: EraserMode,
) {
  const { width, height } = surface;
  const originals = marks.filter(
    (m) =>
      m.id !== "preview" &&
      (mode === "mark" || m.kind === "ink") &&
      m.segments.some((s) => s.page === page),
  );
  const updated = new Map<string, Mark | null>();
  let last: Point | undefined;
  function dab(point: Point) {
    const [x, y] = point;
    const hit = ([l, t, r, b]: Rect) =>
      Math.hypot(
        Math.max(0, l - x, x - r) * width,
        Math.max(0, t - y, y - b) * height,
      ) <= radius;
    for (const original of originals) {
      const m = updated.has(original.id) ? updated.get(original.id) : original;
      if (!m) continue;
      if (m.kind !== "ink") {
        if (
          (m.margin?.page === page && hit(m.margin.rect)) ||
          m.segments.some((s) => s.page === page && s.rects.some(hit))
        )
          updated.set(m.id, null);
        continue;
      }
      const segments: Segment[] = [];
      let changed = false;
      for (const s of m.segments) {
        const parts =
          s.page === page && s.points?.length
            ? cut(s.points, point, radius, surface)
            : null;
        if (!parts) segments.push(s);
        else {
          changed = true;
          // A partial cut leaves independent strokes under the same mark.
          if (mode === "mark") break;
          if (mode === "partial")
            for (const points of parts) segments.push({ ...s, points });
        }
      }
      if (changed)
        updated.set(
          m.id,
          mode !== "mark" && segments.length ? { ...m, segments } : null,
        );
    }
  }
  return (point: Point): Gesture => {
    const [x, y] = point,
      [l, t] = last ?? point;
    const steps = Math.max(
      1,
      Math.ceil(
        Math.hypot((x - l) * width, (y - t) * height) / (radius * 0.55),
      ),
    );
    for (let i = 1; i <= steps; i++)
      dab([l + ((x - l) * i) / steps, t + ((y - t) * i) / steps]);
    last = point;
    return originals
      .filter((m) => updated.has(m.id))
      .map((before) => ({
        before,
        after: updated.get(before.id) ?? undefined,
      }));
  };
}
