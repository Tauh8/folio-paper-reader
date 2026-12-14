import { useId, useState } from "react";
import { CircleDot, Layers, Milestone, Target, Waypoints } from "lucide-react";
import type { Drawing, FlowNode } from "./flowLayout";
import { traceFlow } from "./flowTrace";

function Shape({ node }: { node: FlowNode }) {
  const { width, height, shape } = node;
  const x = width / 2,
    y = height / 2;
  if (shape === "diamond")
    return (
      <polygon
        className="flow-surface"
        points={[0, -y, x, 0, 0, y, -x, 0].join(" ")}
      />
    );
  if (shape === "cylinder")
    return (
      <>
        <path
          className="flow-surface"
          d={
            "M" +
            -x +
            " " +
            (10 - y) +
            " a" +
            x +
            " 10 0 1 1 " +
            width +
            " 0 v" +
            (height - 20) +
            " a" +
            x +
            " 10 0 1 1 " +
            -width +
            " 0 Z"
          }
        />
        <path
          className="flow-rim"
          d={"M" + -x + " " + (10 - y) + " a" + x + " 10 0 1 0 " + width + " 0"}
          fill="none"
        />
      </>
    );
  const rx =
    shape === "circle" || shape === "stadium" ? y : shape === "round" ? 16 : 11;
  return (
    <rect
      className="flow-surface"
      x={-x}
      y={-y}
      width={width}
      height={height}
      rx={rx}
    />
  );
}

function NodeBody({
  node,
  split,
  gradient,
}: {
  node: FlowNode;
  split: boolean;
  gradient: string;
}) {
  const { lines, kind, width, icon, shape } = node;
  const Icon = split
    ? Waypoints
    : kind === "start"
      ? CircleDot
      : kind === "end"
        ? Target
        : shape === "stadium"
          ? Milestone
          : Layers;
  const inset = -width / 2 + 14;
  return (
    <>
      <g fill={kind === "start" ? "url(#" + gradient + ")" : undefined}>
        <Shape node={node} />
      </g>
      {icon && (
        <g
          transform={"translate(" + inset + " -14)"}
          className="flow-icon"
          aria-hidden="true"
        >
          <rect width={28} height={28} rx={9} />
          <Icon
            x={5}
            y={5}
            size={18}
            style={{ width: 18, height: 18 }}
            strokeWidth={1.9}
          />
        </g>
      )}
      <text textAnchor={icon ? "start" : "middle"}>
        {lines.map((line, i) => (
          <tspan
            key={i}
            x={icon ? inset + 38 : 0}
            y={
              (i - (lines.length - 1) / 2) * 19 +
              4.5 +
              (shape === "cylinder" ? 7 : 0)
            }
            className={i >= node.detailsAt ? "flow-detail" : undefined}
          >
            {line}
          </tspan>
        ))}
      </text>
    </>
  );
}

export type FlowSelection = [number | null, (id: number | null) => void];

export default function FlowGraphic({
  drawing,
  selection,
}: {
  drawing: Drawing;
  selection: FlowSelection;
}) {
  const gradient = useId().replace(/:/g, "") + "-ink";
  const [hover, setHover] = useState<number | null>(null);
  const [pin, setPin] = selection;
  const active = pin ?? hover;
  const { width, height, edges, nodes } = drawing;
  const trace = active === null ? null : traceFlow(edges, active);
  function toggle(i: number) {
    if (pin === i) setHover(null);
    setPin(pin === i ? null : i);
  }
  return (
    <svg
      viewBox={"0 0 " + width + " " + height}
      className="flowchart folio-flow"
      role="group"
      aria-label="流程图，选择节点可突出显示上下游路径"
      onClick={() => setPin(null)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && pin !== null) {
          e.preventDefault();
          e.stopPropagation();
          setPin(null);
          setHover(null);
        }
      }}
    >
      <defs>
        <linearGradient id={gradient} x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="var(--origin-start)" />
          <stop offset="1" stopColor="var(--origin-end)" />
        </linearGradient>
      </defs>
      {edges.map((edge, i) => {
        const arrow = (p: { x: number; y: number }, angle: number) => (
          <path
            className="flow-tip"
            transform={
              "translate(" + p.x + " " + p.y + ") rotate(" + angle + ")"
            }
            d="M-8 -3.4 Q-8 -4.5 -6.9 -3.9 L-.5 -.6 Q.3 0 -.5 .6 L-6.9 3.9 Q-8 4.5 -8 3.4 L-7 0Z"
          />
        );
        return (
          <g
            key={i}
            className="flow-edge"
            data-tone={edge.tone}
            data-dim={!!trace && !trace.edges.has(i)}
          >
            <title>
              {nodes[edge.from].label +
                (edge.arrow === "arrow_open"
                  ? " — "
                  : edge.arrow === "double_arrow_point"
                    ? " ↔ "
                    : " → ") +
                nodes[edge.to].label}
            </title>
            <path
              className="flowchart-link"
              d={edge.path}
              fill="none"
              strokeWidth={edge.stroke === "thick" ? 3 : 1.6}
              strokeDasharray={edge.stroke === "dotted" ? "4 4" : undefined}
            />
            {edge.arrow !== "arrow_open" && arrow(edge.head, edge.angle)}
            {edge.arrow === "double_arrow_point" &&
              arrow(edge.tail, edge.angle + 180)}
          </g>
        );
      })}
      {edges.map(
        (edge, i) =>
          edge.lines.length > 0 && (
            <g
              key={i}
              className="flow-label"
              transform={"translate(" + edge.x + " " + edge.y + ")"}
              data-tone={edge.tone}
              data-dim={!!trace && !trace.edges.has(i)}
            >
              <rect
                x={-edge.width / 2}
                y={-edge.height / 2}
                width={edge.width}
                height={edge.height}
                rx={edge.lines.length > 1 ? 7 : 11}
              />
              <text textAnchor="middle">
                {edge.lines.map((line, k) => (
                  <tspan
                    key={k}
                    x="0"
                    y={(k - (edge.lines.length - 1) / 2) * 16 + 4}
                  >
                    {line}
                  </tspan>
                ))}
              </text>
            </g>
          ),
      )}
      {nodes.map((node, i) => (
        <g
          key={i}
          className="node"
          transform={"translate(" + node.x + " " + node.y + ")"}
          data-kind={node.kind}
          data-tone={node.tone}
          data-dim={!!trace && !trace.nodes.has(i)}
          data-active={active === i}
          role="button"
          tabIndex={0}
          aria-label={node.label}
          aria-pressed={pin === i}
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse") setHover(i);
          }}
          onPointerLeave={() => setHover(null)}
          onFocus={(e) => {
            if (e.currentTarget.matches(":focus-visible")) setHover(i);
          }}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle(i);
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
            toggle(i);
          }}
        >
          <NodeBody
            node={node}
            gradient={gradient}
            split={edges.filter((l) => l.from === i).length > 1}
          />
        </g>
      ))}
    </svg>
  );
}
