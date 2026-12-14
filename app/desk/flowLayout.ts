import { Graph } from "dagre-d3-es/src/graphlib/graph.js";
import { layout } from "dagre-d3-es/src/dagre/layout.js";
import type { FlowDB } from "mermaid/dist/diagrams/flowchart/flowDb.js";

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Measure = (text: string) => number;
type Box = Size & Point;
type Step = {
  label: string;
  shape: string;
};
type Link = {
  from: number;
  to: number;
  label: string;
  stroke: string;
  arrow: string;
};
export type Flow = { steps: Step[]; links: Link[]; direction: string };
export type FlowNode = Step &
  Box & {
    lines: string[];
    kind: "start" | "end" | "step";
    tone: number;
    detailsAt: number;
    icon: boolean;
  };
export type FlowEdge = Link &
  Box & {
    lines: string[];
    path: string;
    angle: number;
    head: Point;
    tail: Point;
    tone: number;
  };
export type Drawing = Size & { nodes: FlowNode[]; edges: FlowEdge[] };

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
};
function plain(label: string) {
  return label
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/&(\w+|#39);/g, (s, k) => entities[k] ?? s)
    .trim();
}

// Project the parsed Mermaid graph, never infer connections from the source text.
// Defer compound graphs, authored styling and unsupported semantics to Mermaid.
export function readFlow(
  db: Pick<
    FlowDB,
    "getSubGraphs" | "getVertices" | "getEdges" | "getDirection"
  >,
): Flow | null {
  const vertices = [...db.getVertices().values()],
    edges = db.getEdges();
  if (
    !vertices.length ||
    vertices.length > 60 ||
    edges.length > 100 ||
    db.getSubGraphs().length
  )
    return null;
  const steps: Step[] = [],
    links: Link[] = [];
  const index = new Map<string, number>();
  const rich = (text: string) =>
    /<[^>]+>|\$\$|#\w+;|&(?:#\d+|#x[\da-f]+);/i.test(text);
  for (const v of vertices) {
    const shape = v.type || "square",
      label = plain(v.text ?? v.id);
    if (
      ![
        "rect",
        "square",
        "round",
        "stadium",
        "diamond",
        "circle",
        "cylinder",
      ].includes(shape) ||
      v.labelType === "markdown" ||
      v.icon ||
      v.img ||
      v.classes?.length ||
      v.styles?.length ||
      !label ||
      rich(label) ||
      label.length > 320
    )
      return null;
    index.set(v.id, steps.length);
    steps.push({ label, shape });
  }
  for (const edge of edges) {
    const from = index.get(edge.start),
      to = index.get(edge.end),
      label = plain(edge.text || "");
    const arrow = edge.type ?? "arrow_point";
    if (
      from === undefined ||
      to === undefined ||
      from === to ||
      !["arrow_point", "double_arrow_point", "arrow_open"].includes(arrow) ||
      edge.stroke === "invisible" ||
      edge.labelType === "markdown" ||
      edge.animate ||
      (edge.length ?? 1) > 1 ||
      edge.classes?.length ||
      edge.style?.length ||
      rich(label) ||
      label.length > 80 ||
      links.some(
        (e) =>
          (e.from === from && e.to === to) || (e.from === to && e.to === from),
      )
    )
      return null;
    links.push({ from, to, label, stroke: edge.stroke ?? "normal", arrow });
  }
  return { steps, links, direction: db.getDirection() ?? "TB" };
}

const words = new Intl.Segmenter("zh", { granularity: "word" });
const glyphs = new Intl.Segmenter("zh", { granularity: "grapheme" });
// Keep metrics, Latin words and punctuation intact. Balance lines within each
// author-specified break, so a single character isn't stranded on the last line.
export function wrapLabel(label: string, limit: number, measure: Measure) {
  return label.split(/\n+/).flatMap((paragraph) => {
    const tokens: string[] = [];
    let space = "";
    for (const { segment } of words.segment(paragraph.trim())) {
      if (!segment.trim()) {
        space = " ";
        continue;
      }
      const prev = tokens.at(-1) ?? "";
      const bind =
        /^[，。！？：；、）％%.,:;!?)\]]/.test(segment) ||
        /[(（[≥≤><=±]$/.test(prev) ||
        (/^[0-9]/.test(segment) &&
          /^(?:[≥≤><=±]|[\u3400-\u9fff]{1,3})$/.test(prev));
      const joined = prev + space + segment;
      if (prev && bind && measure(joined) <= limit)
        tokens[tokens.length - 1] = joined;
      else if (measure(segment) <= limit) tokens.push(space + segment);
      else {
        for (const g of glyphs.segment(segment)) {
          tokens.push(space + g.segment);
          space = "";
        }
      }
      space = "";
    }
    function pack(max: number) {
      let line = "";
      const lines: string[] = [];
      for (const token of tokens) {
        if (line && measure(line + token) > max) {
          lines.push(line);
          line = "";
        }
        line += line ? token : token.trimStart();
      }
      if (line) lines.push(line);
      return lines;
    }
    let lines = pack(limit);
    if (lines.length > 1) {
      let lo = 0,
        hi = limit;
      while (hi - lo > 1) {
        const mid = (lo + hi) / 2,
          next = pack(mid);
        if (next.length > lines.length) lo = mid;
        else {
          hi = mid;
          lines = next;
        }
      }
    }
    return lines;
  });
}

function ranksOf(flow: Flow) {
  const g = new Graph().setGraph({});
  flow.steps.forEach((_, i) => g.setNode(String(i), { width: 1, height: 1 }));
  flow.links.forEach((l) => g.setEdge(String(l.from), String(l.to), {}));
  layout(g, {});
  const rows = new Map<number, number[]>();
  for (const id of g.nodes()) {
    const rank = g.node(id).y;
    const row = rows.get(rank) ?? [];
    row.push(Number(id));
    rows.set(rank, row);
  }
  return [...rows.values()];
}

function connector(
  a: FlowNode,
  b: FlowNode,
  points: Point[],
  vertical: boolean,
  label: Point | undefined,
  direction: string,
  arrow: string,
  arrival: number,
) {
  const sign = vertical ? Math.sign(b.y - a.y) : Math.sign(b.x - a.x);
  const feedback = sign !== (/^(BT|RL)$/.test(direction) ? -1 : 1);
  // A return edge needs its own port, away from the forward arrow.
  const port = (node: FlowNode, s: number, near: Point, slot = 0) => {
    const span = vertical ? node.width : node.height;
    const shift = ["diamond", "circle", "cylinder", "stadium"].includes(
      node.shape,
    )
      ? 0
      : feedback
        ? Math.sign(vertical ? near.x - node.x : near.y - node.y) *
          Math.min(38, span * 0.3)
        : slot * Math.min(span * 0.27, span / 2 - 14);
    return {
      x: node.x + (vertical ? shift : (s * node.width) / 2),
      y: node.y + (vertical ? (s * node.height) / 2 : shift),
    };
  };
  const move = (p: Point, by: number) => ({
    x: p.x + (vertical ? 0 : by * sign),
    y: p.y + (vertical ? by * sign : 0),
  });
  const double = arrow === "double_arrow_point",
    open = arrow === "arrow_open";
  const tail = move(port(a, sign, points[1]), double ? 3 : 1),
    head = move(
      port(b, -sign, points[points.length - 2], arrival),
      open ? -1 : -3,
    );
  const stops =
    points.length === 3 ? (label ? [label] : []) : points.slice(1, -1);
  let p = move(tail, double ? 6 : 0),
    path = "M" + p.x + " " + p.y;
  for (const q of [...stops, move(head, open ? 0 : -6)]) {
    const mx = (p.x + q.x) / 2,
      my = (p.y + q.y) / 2;
    path += vertical
      ? " C" + p.x + " " + my + " " + q.x + " " + my + " " + q.x + " " + q.y
      : " C" + mx + " " + p.y + " " + mx + " " + q.y + " " + q.x + " " + q.y;
    p = q;
  }
  return {
    path,
    tail,
    head,
    angle: vertical ? 90 * sign : sign === 1 ? 0 : 180,
  };
}

export function flowDrawing(
  flow: Flow,
  wide: boolean,
  measure: Measure,
): Drawing {
  const rows = ranksOf(flow);
  const singleWidth = Math.min(
    wide ? 268 : 236,
    Math.max(
      wide ? 214 : 182,
      ...flow.steps.flatMap((s) =>
        s.label.split("\n").map((t) => measure(t) + 70),
      ),
    ),
  );
  const horizontal = /^(LR|RL)$/.test(flow.direction);
  const direction =
    horizontal && !wide && rows.length > 2
      ? flow.direction === "LR"
        ? "TB"
        : "BT"
      : flow.direction;
  const vertical = !/^(LR|RL)$/.test(direction);
  const gap = wide ? 24 : 10;
  const graph = new Graph().setGraph({
    rankdir: direction,
    ranksep: wide ? 52 : 34,
    nodesep: gap,
    edgesep: gap + 4,
    marginx: wide ? 26 : 12,
    marginy: wide ? 28 : 19,
  });
  const nodes: FlowNode[] = [];
  for (const row of rows) {
    const count = vertical ? row.length : rows.length;
    const width =
      count === 1 ? singleWidth : wide ? 190 : count === 2 ? 144 : 100;
    for (const id of row) {
      const step = flow.steps[id];
      const kind = !flow.links.some((e) => e.to === id)
        ? "start"
        : !flow.links.some((e) => e.from === id)
          ? "end"
          : "step";
      const icon =
        width >= 180 && !["circle", "diamond", "cylinder"].includes(step.shape);
      const special = step.shape === "diamond" || step.shape === "circle";
      const limit = special ? width * 0.53 : width - (icon ? 62 : 14);
      // Align repeated labelled measurements across sibling cards.
      const metrics = step.label.split(
        /\s+(?=(?:[\u3400-\u9fff]{1,4}|[A-Za-z]+)\s*[≥≤=<>]?\s*\d+(?:\.\d+)?[%％])/,
      );
      const paragraphs = (
        metrics.length >= 3 ? metrics.join("\n") : step.label
      ).split(/\n+/);
      const lines = wrapLabel(paragraphs[0], limit, measure),
        detailsAt = lines.length;
      for (const detail of paragraphs.slice(1))
        lines.push(...wrapLabel(detail, limit, measure));
      let height = Math.max(icon ? 54 : 44, lines.length * 19 + 22);
      if (step.shape === "diamond") height *= 2;
      if (step.shape === "circle")
        height = Math.max(
          height * 1.35,
          Math.min(width, Math.max(...lines.map(measure)) + 34),
        );
      if (step.shape === "cylinder") height += 14;
      const tone =
        row.length > 1 ? row.indexOf(id) % 4 : kind === "end" ? 2 : 0;
      nodes[id] = {
        ...step,
        kind,
        tone,
        icon,
        lines,
        detailsAt,
        x: 0,
        y: 0,
        width: step.shape === "circle" ? height : width,
        height,
      };
    }
    const max = Math.max(...row.map((i) => nodes[i].height));
    for (const i of row) {
      const n = nodes[i];
      if (
        vertical &&
        !row.some((j) =>
          ["diamond", "circle", "cylinder"].includes(nodes[j].shape),
        )
      )
        n.height = max;
      graph.setNode(String(i), n);
    }
  }
  const labels = flow.links.map((e) => {
    const lines = wrapLabel(e.label, wide ? 130 : 78, measure);
    const box = {
      lines,
      width: lines.length ? Math.max(27, ...lines.map(measure)) + 10 : 0,
      height: lines.length ? lines.length * 16 + 5 : 0,
      labelpos: "c",
    };
    graph.setEdge(String(e.from), String(e.to), box);
    return box;
  });
  layout(graph, {});
  // Keep incoming arrowheads separate and in the same order as the branches.
  const arrival = new Map<Link, number>();
  const across = vertical ? "x" : "y";
  for (const id of graph.nodes()) {
    const incoming = flow.links
      .filter((e) => e.to === Number(id))
      .sort((a, b) => nodes[a.from][across] - nodes[b.from][across]);
    if (incoming.length > 1)
      incoming.forEach((link, i) =>
        arrival.set(link, (2 * i) / (incoming.length - 1) - 1),
      );
  }
  const edges = flow.links.map((e, i) => {
    const a = nodes[e.from],
      b = nodes[e.to];
    const data = graph.edge(String(e.from), String(e.to));
    const label = labels[i];
    const route = connector(
      a,
      b,
      data.points,
      vertical,
      label.lines.length ? data : undefined,
      direction,
      e.arrow,
      arrival.get(e) ?? 0,
    );
    return {
      ...e,
      ...label,
      ...route,
      x: data.x ?? 0,
      y: data.y ?? 0,
      tone: flow.links.some((l) => l !== e && l.from === e.from)
        ? b.tone
        : a.tone,
    };
  });
  const { width, height } = graph.graph();
  if (!Number.isFinite(width + height)) throw Error("Invalid graph bounds");
  return { width, height, nodes, edges };
}

export function flowViews(db: FlowDB) {
  const flow = readFlow(db);
  const context = document.createElement("canvas").getContext("2d");
  if (!flow || !context) return null;
  context.font = '600 13px system-ui, "PingFang SC", sans-serif';
  const widths = new Map<string, number>();
  const measure = (s: string) => {
    const w = widths.get(s) ?? context.measureText(s).width;
    widths.set(s, w);
    return w;
  };
  return {
    compact: flowDrawing(flow, false, measure),
    wide: flowDrawing(flow, true, measure),
  };
}
