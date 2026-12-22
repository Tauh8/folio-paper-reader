/**
 * High-scale force-directed graph layout & spatial indexing engine.
 *
 * Designed to stay 60fps smooth for 3,000–10,000+ academic papers:
 * - Flat Float32Array / Int32Array state (zero per-frame GC allocation)
 * - Barnes-Hut quadtree O(N log N) repulsion approximation (theta = 0.85)
 * - Degree-normalized spring forces so mega-hubs (e.g. 300+ NeurIPS papers)
 *   never collapse into singularities or explode off-canvas
 * - Inline Blob Web Worker so layout runs completely off the UI thread
 * - O(1) spatial hash grid for instant hover & click hit-testing
 */

import type { GraphEdge, GraphNode } from "./libraryMeta.ts";

export type GraphLayoutInput = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  previousPositions?: Map<string, { x: number; y: number }>;
};

export type FlatGraphState = {
  count: number;
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  radius: Float32Array;
  degree: Int32Array;
  kindCode: Uint8Array; // 0 = paper, 1 = author, 2 = venue
  edgeSrc: Int32Array;
  edgeDst: Int32Array;
  edgeKind: Uint8Array; // 0 = author, 1 = venue, 2 = manual
  idToIndex: Map<string, number>;
};

export type GraphBounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
};

export function nodeRadius(node: GraphNode, totalNodes = 0): number {
  const denseScale = totalNodes > 600 ? 0.72 : totalNodes > 200 ? 0.85 : 1;
  if (node.kind === "paper")
    return Math.min(18, (8 + Math.sqrt(node.degree) * 2.4) * denseScale);
  if (node.kind === "venue")
    return Math.min(20, (10 + Math.sqrt(node.degree) * 2.1) * denseScale);
  return Math.min(16, (7.5 + Math.sqrt(node.degree) * 1.9) * denseScale);
}

/**
 * Deterministic golden-angle spiral initialization scaled by sqrt(N) so
 * even 5,000+ nodes start cleanly separated with zero explosive overlap.
 */
export function buildFlatGraphState(input: GraphLayoutInput): FlatGraphState {
  const { nodes, edges, previousPositions } = input;
  const count = nodes.length;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const radius = new Float32Array(count);
  const degree = new Int32Array(count);
  const kindCode = new Uint8Array(count);
  const idToIndex = new Map<string, number>();

  const goldenAngle = 2.399963229728653; // pi * (3 - sqrt(5))
  const spread = Math.max(26, Math.min(44, 24 + Math.sqrt(count) * 0.25));

  for (let i = 0; i < count; i++) {
    const n = nodes[i];
    idToIndex.set(n.id, i);
    radius[i] = nodeRadius(n, count);
    degree[i] = n.degree;
    kindCode[i] = n.kind === "paper" ? 0 : n.kind === "author" ? 1 : 2;

    const prev = previousPositions?.get(n.id);
    if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y)) {
      x[i] = prev.x;
      y[i] = prev.y;
    } else {
      const band = n.kind === "venue" ? 0.45 : n.kind === "author" ? 0.78 : 1.0;
      const r = Math.sqrt(i + 1) * spread * band;
      const theta = i * goldenAngle;
      x[i] = Math.cos(theta) * r;
      y[i] = Math.sin(theta) * r;
    }
  }

  let validEdges = 0;
  for (let i = 0; i < edges.length; i++) {
    if (idToIndex.has(edges[i].source) && idToIndex.has(edges[i].target)) {
      validEdges += 1;
    }
  }
  const edgeSrc = new Int32Array(validEdges);
  const edgeDst = new Int32Array(validEdges);
  const edgeKind = new Uint8Array(validEdges);
  let k = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const si = idToIndex.get(e.source);
    const ti = idToIndex.get(e.target);
    if (si === undefined || ti === undefined) continue;
    edgeSrc[k] = si;
    edgeDst[k] = ti;
    edgeKind[k] = e.kind === "author" ? 0 : e.kind === "venue" ? 1 : 2;
    k += 1;
  }

  return {
    count,
    x,
    y,
    vx,
    vy,
    radius,
    degree,
    kindCode,
    edgeSrc,
    edgeDst,
    edgeKind,
    idToIndex,
  };
}

/**
 * Reusable zero-GC flat-array Barnes-Hut Quadtree.
 */
export class BarnesHutTree {
  private cap: number;
  cx: Float32Array;
  cy: Float32Array;
  half: Float32Array;
  comX: Float32Array;
  comY: Float32Array;
  mass: Float32Array;
  body: Int32Array; // -1 = empty, >=0 = leaf body index, -2 = internal node
  child: Int32Array; // 4 * cap
  size = 0;

  constructor(initialCap = 2048) {
    this.cap = Math.max(64, initialCap);
    this.cx = new Float32Array(this.cap);
    this.cy = new Float32Array(this.cap);
    this.half = new Float32Array(this.cap);
    this.comX = new Float32Array(this.cap);
    this.comY = new Float32Array(this.cap);
    this.mass = new Float32Array(this.cap);
    this.body = new Int32Array(this.cap);
    this.child = new Int32Array(this.cap * 4);
  }

  private grow() {
    const nextCap = this.cap * 2;
    const growF = (a: Float32Array) => {
      const b = new Float32Array(nextCap);
      b.set(a);
      return b;
    };
    const growI = (a: Int32Array, mult = 1) => {
      const b = new Int32Array(nextCap * mult);
      b.set(a);
      return b;
    };
    this.cx = growF(this.cx);
    this.cy = growF(this.cy);
    this.half = growF(this.half);
    this.comX = growF(this.comX);
    this.comY = growF(this.comY);
    this.mass = growF(this.mass);
    this.body = growI(this.body, 1);
    this.child = growI(this.child, 4);
    this.cap = nextCap;
  }

  private alloc(cx: number, cy: number, half: number): number {
    if (this.size >= this.cap) this.grow();
    const id = this.size++;
    this.cx[id] = cx;
    this.cy[id] = cy;
    this.half[id] = half;
    this.comX[id] = 0;
    this.comY[id] = 0;
    this.mass[id] = 0;
    this.body[id] = -1;
    const base = id * 4;
    this.child[base] = -1;
    this.child[base + 1] = -1;
    this.child[base + 2] = -1;
    this.child[base + 3] = -1;
    return id;
  }

  build(x: Float32Array, y: Float32Array, count: number) {
    this.size = 0;
    if (count === 0) return;

    let minX = x[0];
    let maxX = x[0];
    let minY = y[0];
    let maxY = y[0];
    for (let i = 1; i < count; i++) {
      const xi = x[i];
      const yi = y[i];
      if (xi < minX) minX = xi;
      if (xi > maxX) maxX = xi;
      if (yi < minY) minY = yi;
      if (yi > maxY) maxY = yi;
    }
    const half = Math.max(64, Math.max(maxX - minX, maxY - minY) * 0.52 + 8);
    this.alloc((minX + maxX) * 0.5, (minY + maxY) * 0.5, half);

    for (let i = 0; i < count; i++) {
      this.insert(0, i, x[i], y[i], x, y, 0);
    }
  }

  private insert(
    nodeIdx: number,
    bodyIdx: number,
    bx: number,
    by: number,
    xs: Float32Array,
    ys: Float32Array,
    depth: number,
  ) {
    const prevMass = this.mass[nodeIdx];
    const nextMass = prevMass + 1;
    this.comX[nodeIdx] = (this.comX[nodeIdx] * prevMass + bx) / nextMass;
    this.comY[nodeIdx] = (this.comY[nodeIdx] * prevMass + by) / nextMass;
    this.mass[nodeIdx] = nextMass;

    const existing = this.body[nodeIdx];
    if (existing === -1) {
      this.body[nodeIdx] = bodyIdx;
      return;
    }

    // Coincident positions beyond depth limit simply accumulate mass on the cell
    if (depth >= 22 || this.half[nodeIdx] < 0.25) {
      return;
    }

    if (existing >= 0) {
      this.body[nodeIdx] = -2;
      const ex = xs[existing];
      const ey = ys[existing];
      const eq =
        (ex >= this.cx[nodeIdx] ? 1 : 0) + (ey >= this.cy[nodeIdx] ? 2 : 0);
      const ec = this.ensureChild(nodeIdx, eq);
      this.insert(ec, existing, ex, ey, xs, ys, depth + 1);
    }

    const q =
      (bx >= this.cx[nodeIdx] ? 1 : 0) + (by >= this.cy[nodeIdx] ? 2 : 0);
    const c = this.ensureChild(nodeIdx, q);
    this.insert(c, bodyIdx, bx, by, xs, ys, depth + 1);
  }

  private ensureChild(nodeIdx: number, quad: number): number {
    const slot = nodeIdx * 4 + quad;
    let c = this.child[slot];
    if (c !== -1) return c;
    const h = this.half[nodeIdx] * 0.5;
    const ncx = this.cx[nodeIdx] + (quad & 1 ? h : -h);
    const ncy = this.cy[nodeIdx] + (quad & 2 ? h : -h);
    c = this.alloc(ncx, ncy, h);
    // `alloc` may resize `this.child`, so write after alloc returns!
    this.child[slot] = c;
    return c;
  }

  accumulateForce(
    bodyIdx: number,
    bx: number,
    by: number,
    repulsion: number,
    thetaSq: number,
    alpha: number,
    vx: Float32Array,
    vy: Float32Array,
    stack: Int32Array,
  ) {
    if (this.size === 0) return;
    let sp = 0;
    stack[sp++] = 0;
    let fx = 0;
    let fy = 0;

    while (sp > 0) {
      const nodeIdx = stack[--sp];
      const m = this.mass[nodeIdx];
      if (m <= 0) continue;
      const b = this.body[nodeIdx];
      if (b === bodyIdx) continue;

      let dx = this.comX[nodeIdx] - bx;
      let dy = this.comY[nodeIdx] - by;
      let distSq = dx * dx + dy * dy;

      const size = this.half[nodeIdx] * 2;
      if (b >= 0 || size * size < thetaSq * distSq) {
        if (distSq < 16) {
          dx = ((bodyIdx & 1) === 0 ? 1 : -1) * 2.2;
          dy = ((nodeIdx & 1) === 0 ? 1 : -1) * 2.2;
          distSq = dx * dx + dy * dy;
        }
        const invDist = 1 / Math.sqrt(distSq);
        const f = ((repulsion * m) / (distSq + 48)) * alpha;
        fx -= dx * invDist * f;
        fy -= dy * invDist * f;
      } else {
        const base = nodeIdx * 4;
        for (let q = 0; q < 4; q++) {
          const c = this.child[base + q];
          if (c !== -1) {
            if (sp < stack.length) stack[sp++] = c;
          }
        }
      }
    }

    vx[bodyIdx] += fx;
    vy[bodyIdx] += fy;
  }
}

/**
 * Performs a single O(N log N) Barnes-Hut force-directed physics step.
 */
export function stepBarnesHut(
  state: FlatGraphState,
  tree: BarnesHutTree,
  stack: Int32Array,
  alpha: number,
  pinnedIndex = -1,
): number {
  const { count, x, y, vx, vy, degree, edgeSrc, edgeDst, edgeKind } = state;
  if (count === 0) return 0;

  const repulsion = count > 1500 ? 1650 : count > 400 ? 2100 : 2800;
  const gravity = count > 1500 ? 0.022 : 0.016;
  const thetaSq = 0.85 * 0.85;

  tree.build(x, y, count);

  for (let i = 0; i < count; i++) {
    // Soft radial gravity keeps disconnected islands compact & centered
    vx[i] += -x[i] * gravity * alpha;
    vy[i] += -y[i] * gravity * alpha;
    tree.accumulateForce(
      i,
      x[i],
      y[i],
      repulsion,
      thetaSq,
      alpha,
      vx,
      vy,
      stack,
    );
  }

  const edgeLen = edgeSrc.length;
  for (let e = 0; e < edgeLen; e++) {
    const a = edgeSrc[e];
    const b = edgeDst[e];
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    const kind = edgeKind[e];
    const maxDeg = Math.max(1, degree[a], degree[b]);
    const targetDist =
      kind === 2
        ? 88
        : kind === 1
          ? Math.min(260, 108 + Math.sqrt(maxDeg) * 9)
          : Math.min(200, 92 + Math.sqrt(maxDeg) * 6);
    // Normalize stiffness by hub degree so 300-paper hubs don't collapse or oscillate
    const baseStiff = kind === 2 ? 0.085 : 0.055;
    const stiffness = baseStiff / Math.pow(maxDeg, 0.35);
    const pull = (dist - targetDist) * stiffness * alpha;
    const fx = (dx / dist) * pull;
    const fy = (dy / dist) * pull;
    vx[a] += fx;
    vy[a] += fy;
    vx[b] -= fx;
    vy[b] -= fy;
  }

  const damping = 0.78;
  const maxStep = count > 1000 ? 28 : 20;
  let maxSpeed = 0;

  for (let i = 0; i < count; i++) {
    if (i === pinnedIndex) {
      vx[i] = 0;
      vy[i] = 0;
      continue;
    }
    vx[i] *= damping;
    vy[i] *= damping;
    const speed = Math.hypot(vx[i], vy[i]);
    if (speed > maxStep) {
      const scale = maxStep / speed;
      vx[i] *= scale;
      vy[i] *= scale;
    }
    x[i] += vx[i];
    y[i] += vy[i];
    if (speed > maxSpeed) maxSpeed = speed;
  }

  return maxSpeed;
}

/**
 * Computes robust bounding box (using 2%–98% percentiles on large graphs
 * so isolated outlier nodes don't shrink the whole graph to a speck).
 */
export function computeGraphBounds(
  x: Float32Array,
  y: Float32Array,
  count: number,
): GraphBounds {
  if (count === 0) {
    return {
      minX: -200,
      maxX: 200,
      minY: -150,
      maxY: 150,
      cx: 0,
      cy: 0,
      width: 400,
      height: 300,
    };
  }
  let minX: number;
  let maxX: number;
  let minY: number;
  let maxY: number;
  if (count > 80) {
    const sx = Float32Array.from(x.subarray(0, count)).sort();
    const sy = Float32Array.from(y.subarray(0, count)).sort();
    const lo = Math.floor(count * 0.02);
    const hi = Math.min(count - 1, Math.ceil(count * 0.98));
    minX = sx[lo] - 48;
    maxX = sx[hi] + 48;
    minY = sy[lo] - 48;
    maxY = sy[hi] + 48;
  } else {
    minX = Infinity;
    maxX = -Infinity;
    minY = Infinity;
    maxY = -Infinity;
    for (let i = 0; i < count; i++) {
      if (x[i] < minX) minX = x[i];
      if (x[i] > maxX) maxX = x[i];
      if (y[i] < minY) minY = y[i];
      if (y[i] > maxY) maxY = y[i];
    }
    minX -= 48;
    maxX += 48;
    minY -= 48;
    maxY += 48;
  }
  const width = Math.max(140, maxX - minX);
  const height = Math.max(140, maxY - minY);
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    width,
    height,
  };
}

/**
 * O(1) spatial hash grid for instant hover/click hit-testing across thousands of nodes.
 */
export class SpatialGrid {
  private cellSize: number;
  private cells = new Map<string, number[]>();

  constructor(cellSize = 48) {
    this.cellSize = cellSize;
  }

  rebuild(x: Float32Array, y: Float32Array, count: number) {
    this.cells.clear();
    const inv = 1 / this.cellSize;
    for (let i = 0; i < count; i++) {
      const gx = Math.floor(x[i] * inv);
      const gy = Math.floor(y[i] * inv);
      const key = `${gx},${gy}`;
      let list = this.cells.get(key);
      if (!list) {
        list = [];
        this.cells.set(key, list);
      }
      list.push(i);
    }
  }

  hitTest(
    wx: number,
    wy: number,
    x: Float32Array,
    y: Float32Array,
    radius: Float32Array,
    padWorld: number,
  ): number {
    const inv = 1 / this.cellSize;
    const gx = Math.floor(wx * inv);
    const gy = Math.floor(wy * inv);
    const span = Math.max(1, Math.ceil((22 + padWorld) * inv));
    let best = -1;
    let bestDistSq = Infinity;
    for (let ox = -span; ox <= span; ox++) {
      for (let oy = -span; oy <= span; oy++) {
        const list = this.cells.get(`${gx + ox},${gy + oy}`);
        if (!list) continue;
        for (let j = 0; j < list.length; j++) {
          const i = list[j];
          const dx = wx - x[i];
          const dy = wy - y[i];
          const hitR = radius[i] + padWorld;
          const dSq = dx * dx + dy * dy;
          if (dSq <= hitR * hitR && dSq < bestDistSq) {
            bestDistSq = dSq;
            best = i;
          }
        }
      }
    }
    return best;
  }
}

export type LayoutRunner = {
  pinNode: (index: number, x: number, y: number) => void;
  unpinNode: () => void;
  terminate: () => void;
};

/**
 * Self-contained inline Blob Web Worker source mirroring `stepBarnesHut`.
 * Runs physics completely off the main thread and streams Float32Array positions.
 */
const WORKER_SCRIPT = `
class Quadtree {
  constructor(cap) {
    this.cap = Math.max(64, cap);
    this.cx = new Float32Array(this.cap);
    this.cy = new Float32Array(this.cap);
    this.half = new Float32Array(this.cap);
    this.comX = new Float32Array(this.cap);
    this.comY = new Float32Array(this.cap);
    this.mass = new Float32Array(this.cap);
    this.body = new Int32Array(this.cap);
    this.child = new Int32Array(this.cap * 4);
    this.size = 0;
  }
  grow() {
    const nc = this.cap * 2;
    const gf = (a) => { const b = new Float32Array(nc); b.set(a); return b; };
    const gi = (a, m) => { const b = new Int32Array(nc * m); b.set(a); return b; };
    this.cx = gf(this.cx); this.cy = gf(this.cy); this.half = gf(this.half);
    this.comX = gf(this.comX); this.comY = gf(this.comY); this.mass = gf(this.mass);
    this.body = gi(this.body, 1); this.child = gi(this.child, 4);
    this.cap = nc;
  }
  alloc(cx, cy, half) {
    if (this.size >= this.cap) this.grow();
    const id = this.size++;
    this.cx[id] = cx; this.cy[id] = cy; this.half[id] = half;
    this.comX[id] = 0; this.comY[id] = 0; this.mass[id] = 0;
    this.body[id] = -1;
    const base = id * 4;
    this.child[base] = -1; this.child[base+1] = -1; this.child[base+2] = -1; this.child[base+3] = -1;
    return id;
  }
  build(x, y, count) {
    this.size = 0;
    if (!count) return;
    let minX = x[0], maxX = x[0], minY = y[0], maxY = y[0];
    for (let i = 1; i < count; i++) {
      if (x[i] < minX) minX = x[i]; if (x[i] > maxX) maxX = x[i];
      if (y[i] < minY) minY = y[i]; if (y[i] > maxY) maxY = y[i];
    }
    const half = Math.max(64, Math.max(maxX - minX, maxY - minY) * 0.52 + 8);
    this.alloc((minX + maxX) * 0.5, (minY + maxY) * 0.5, half);
    for (let i = 0; i < count; i++) this.insert(0, i, x[i], y[i], x, y, 0);
  }
  ensureChild(nodeIdx, quad) {
    const slot = nodeIdx * 4 + quad;
    let c = this.child[slot];
    if (c !== -1) return c;
    const h = this.half[nodeIdx] * 0.5;
    c = this.alloc(this.cx[nodeIdx] + (quad & 1 ? h : -h), this.cy[nodeIdx] + (quad & 2 ? h : -h), h);
    this.child[slot] = c;
    return c;
  }
  insert(nodeIdx, bodyIdx, bx, by, xs, ys, depth) {
    const pm = this.mass[nodeIdx], nm = pm + 1;
    this.comX[nodeIdx] = (this.comX[nodeIdx] * pm + bx) / nm;
    this.comY[nodeIdx] = (this.comY[nodeIdx] * pm + by) / nm;
    this.mass[nodeIdx] = nm;
    const ex = this.body[nodeIdx];
    if (ex === -1) { this.body[nodeIdx] = bodyIdx; return; }
    if (depth >= 22 || this.half[nodeIdx] < 0.25) return;
    if (ex >= 0) {
      this.body[nodeIdx] = -2;
      const eq = (xs[ex] >= this.cx[nodeIdx] ? 1 : 0) + (ys[ex] >= this.cy[nodeIdx] ? 2 : 0);
      this.insert(this.ensureChild(nodeIdx, eq), ex, xs[ex], ys[ex], xs, ys, depth + 1);
    }
    const q = (bx >= this.cx[nodeIdx] ? 1 : 0) + (by >= this.cy[nodeIdx] ? 2 : 0);
    this.insert(this.ensureChild(nodeIdx, q), bodyIdx, bx, by, xs, ys, depth + 1);
  }
  force(bodyIdx, bx, by, repulsion, thetaSq, alpha, vx, vy, stack) {
    if (!this.size) return;
    let sp = 0, fx = 0, fy = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const ni = stack[--sp];
      const m = this.mass[ni];
      if (m <= 0) continue;
      const b = this.body[ni];
      if (b === bodyIdx) continue;
      let dx = this.comX[ni] - bx, dy = this.comY[ni] - by;
      let dSq = dx * dx + dy * dy;
      const sz = this.half[ni] * 2;
      if (b >= 0 || sz * sz < thetaSq * dSq) {
        if (dSq < 16) {
          dx = ((bodyIdx & 1) === 0 ? 1 : -1) * 2.2;
          dy = ((ni & 1) === 0 ? 1 : -1) * 2.2;
          dSq = dx * dx + dy * dy;
        }
        const inv = 1 / Math.sqrt(dSq);
        const f = ((repulsion * m) / (dSq + 48)) * alpha;
        fx -= dx * inv * f; fy -= dy * inv * f;
      } else {
        const base = ni * 4;
        for (let q = 0; q < 4; q++) {
          const c = this.child[base + q];
          if (c !== -1 && sp < stack.length) stack[sp++] = c;
        }
      }
    }
    vx[bodyIdx] += fx; vy[bodyIdx] += fy;
  }
}

let count = 0, x, y, vx, vy, degree, edgeSrc, edgeDst, edgeKind;
let tree, stack, alpha = 0, pinned = -1, timer = null;

function step(a) {
  const repulsion = count > 1500 ? 1650 : count > 400 ? 2100 : 2800;
  const gravity = count > 1500 ? 0.022 : 0.016;
  const thetaSq = 0.85 * 0.85;
  tree.build(x, y, count);
  for (let i = 0; i < count; i++) {
    vx[i] += -x[i] * gravity * a;
    vy[i] += -y[i] * gravity * a;
    tree.force(i, x[i], y[i], repulsion, thetaSq, a, vx, vy, stack);
  }
  const el = edgeSrc.length;
  for (let e = 0; e < el; e++) {
    const sa = edgeSrc[e], sb = edgeDst[e];
    const dx = x[sb] - x[sa], dy = y[sb] - y[sa];
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    const kind = edgeKind[e];
    const maxDeg = Math.max(1, degree[sa], degree[sb]);
    const target = kind === 2 ? 88 : kind === 1 ? Math.min(260, 108 + Math.sqrt(maxDeg) * 9) : Math.min(200, 92 + Math.sqrt(maxDeg) * 6);
    const stiff = (kind === 2 ? 0.085 : 0.055) / Math.pow(maxDeg, 0.35);
    const pull = (dist - target) * stiff * a;
    const fx = (dx / dist) * pull, fy = (dy / dist) * pull;
    vx[sa] += fx; vy[sa] += fy; vx[sb] -= fx; vy[sb] -= fy;
  }
  const maxStep = count > 1000 ? 28 : 20;
  let maxSp = 0;
  for (let i = 0; i < count; i++) {
    if (i === pinned) { vx[i] = 0; vy[i] = 0; continue; }
    vx[i] *= 0.78; vy[i] *= 0.78;
    const sp = Math.hypot(vx[i], vy[i]);
    if (sp > maxStep) { const sc = maxStep / sp; vx[i] *= sc; vy[i] *= sc; }
    x[i] += vx[i]; y[i] += vy[i];
    if (sp > maxSp) maxSp = sp;
  }
  return maxSp;
}

function sendFrame(done, initial) {
  const ox = new Float32Array(x);
  const oy = new Float32Array(y);
  self.postMessage({ type: "frame", x: ox, y: oy, done, initial }, [ox.buffer, oy.buffer]);
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (alpha <= 0.015 && pinned === -1) {
      sendFrame(true, false);
      return;
    }
    const batch = count > 1500 ? 2 : count > 400 ? 3 : 4;
    let maxSp = 0;
    for (let b = 0; b < batch; b++) {
      const a = pinned !== -1 ? Math.max(alpha, 0.25) : alpha;
      maxSp = step(a);
      if (pinned === -1) alpha *= 0.965;
    }
    const done = pinned === -1 && (alpha <= 0.015 || maxSp < 0.12);
    if (done) alpha = 0;
    sendFrame(done, false);
    if (!done) schedule();
  }, 16);
}

self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === "init") {
    count = m.count;
    x = new Float32Array(m.x);
    y = new Float32Array(m.y);
    vx = new Float32Array(count);
    vy = new Float32Array(count);
    degree = new Int32Array(m.degree);
    edgeSrc = new Int32Array(m.edgeSrc);
    edgeDst = new Int32Array(m.edgeDst);
    edgeKind = new Uint8Array(m.edgeKind);
    tree = new Quadtree(Math.max(256, count * 2));
    stack = new Int32Array(Math.max(256, count * 2));
    pinned = -1;
    // Fast initial settle (budget-capped by graph size) so first paint is already structured
    const warmup = m.reducedMotion ? (count > 800 ? 36 : 90) : (count > 1200 ? 18 : count > 300 ? 28 : 48);
    for (let k = 0; k < warmup; k++) {
      step(Math.max(0.2, 1 - k / (warmup + 18)));
    }
    alpha = m.reducedMotion ? 0 : (count > 1200 ? 0.55 : 0.65);
    sendFrame(alpha === 0, true);
    if (alpha > 0) schedule();
  } else if (m.type === "pin") {
    pinned = m.index;
    if (pinned >= 0 && pinned < count) {
      x[pinned] = m.x; y[pinned] = m.y; vx[pinned] = 0; vy[pinned] = 0;
      alpha = Math.max(alpha, 0.28);
      schedule();
    }
  } else if (m.type === "unpin") {
    pinned = -1;
    alpha = Math.max(alpha, 0.22);
    schedule();
  }
};
`;

/**
 * Starts an asynchronous off-main-thread layout runner (with automatic
 * time-sliced main-thread fallback if Blob Workers are unavailable).
 */
export function createGraphLayoutRunner(
  state: FlatGraphState,
  options: {
    reducedMotion: boolean;
    onFrame: (
      x: Float32Array,
      y: Float32Array,
      meta: { done: boolean; initial: boolean },
    ) => void;
  },
): LayoutRunner {
  const { count } = state;
  if (count === 0) {
    options.onFrame(state.x, state.y, { done: true, initial: true });
    return {
      pinNode: () => {},
      unpinNode: () => {},
      terminate: () => {},
    };
  }

  // Prefer Blob Web Worker so UI thread stays 100% responsive even at 5,000+ nodes
  if (typeof Worker !== "undefined" && typeof Blob !== "undefined") {
    try {
      const blob = new Blob([WORKER_SCRIPT], {
        type: "application/javascript",
      });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      URL.revokeObjectURL(url);

      worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data;
        if (msg?.type === "frame") {
          options.onFrame(msg.x as Float32Array, msg.y as Float32Array, {
            done: Boolean(msg.done),
            initial: Boolean(msg.initial),
          });
        }
      };

      const initX = new Float32Array(state.x);
      const initY = new Float32Array(state.y);
      const initDeg = new Int32Array(state.degree);
      const initSrc = new Int32Array(state.edgeSrc);
      const initDst = new Int32Array(state.edgeDst);
      const initKind = new Uint8Array(state.edgeKind);
      worker.postMessage(
        {
          type: "init",
          count,
          x: initX,
          y: initY,
          degree: initDeg,
          edgeSrc: initSrc,
          edgeDst: initDst,
          edgeKind: initKind,
          reducedMotion: options.reducedMotion,
        },
        [
          initX.buffer,
          initY.buffer,
          initDeg.buffer,
          initSrc.buffer,
          initDst.buffer,
          initKind.buffer,
        ],
      );

      return {
        pinNode: (index, px, py) =>
          worker.postMessage({ type: "pin", index, x: px, y: py }),
        unpinNode: () => worker.postMessage({ type: "unpin" }),
        terminate: () => worker.terminate(),
      };
    } catch {
      // Fall through to time-sliced main-thread fallback
    }
  }

  // Time-sliced rAF fallback using the exact same O(N log N) Barnes-Hut engine
  const tree = new BarnesHutTree(Math.max(256, count * 2));
  const stack = new Int32Array(Math.max(256, count * 2));
  let alpha = options.reducedMotion ? 0 : 0.65;
  let pinned = -1;
  let raf = 0;
  let stopped = false;

  const warmup = count > 800 ? 12 : 36;
  for (let k = 0; k < warmup; k++) {
    stepBarnesHut(state, tree, stack, Math.max(0.2, 1 - k / (warmup + 15)), -1);
  }
  options.onFrame(state.x, state.y, { done: alpha === 0, initial: true });

  const tick = () => {
    if (stopped) return;
    if (alpha <= 0.015 && pinned === -1) {
      raf = 0;
      options.onFrame(state.x, state.y, { done: true, initial: false });
      return;
    }
    const maxSp = stepBarnesHut(
      state,
      tree,
      stack,
      pinned !== -1 ? Math.max(alpha, 0.25) : alpha,
      pinned,
    );
    if (pinned === -1) {
      alpha *= 0.96;
      if (maxSp < 0.12) alpha = 0;
    }
    const done = pinned === -1 && alpha <= 0.015;
    options.onFrame(state.x, state.y, { done, initial: false });
    if (!done) raf = requestAnimationFrame(tick);
    else raf = 0;
  };
  if (alpha > 0) raf = requestAnimationFrame(tick);

  return {
    pinNode: (index, px, py) => {
      pinned = index;
      if (index >= 0 && index < state.count) {
        state.x[index] = px;
        state.y[index] = py;
        state.vx[index] = 0;
        state.vy[index] = 0;
        alpha = Math.max(alpha, 0.28);
        if (!raf && !stopped) raf = requestAnimationFrame(tick);
      }
    },
    unpinNode: () => {
      pinned = -1;
      alpha = Math.max(alpha, 0.22);
      if (!raf && !stopped) raf = requestAnimationFrame(tick);
    },
    terminate: () => {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
    },
  };
}
