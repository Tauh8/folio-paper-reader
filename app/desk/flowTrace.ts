// Walk each direction independently. A sibling feeding a common destination
// is not a descendant of the selected branch.
export function traceFlow(
  links: { from: number; to: number }[],
  start: number,
) {
  const edges = new Set<number>(),
    nodes = new Set([start]);
  for (const reverse of [false, true]) {
    const seen = new Set([start]);
    for (const id of seen) {
      links.forEach(({ from, to }, i) => {
        if ((reverse ? to : from) !== id) return;
        const next = reverse ? from : to;
        edges.add(i);
        nodes.add(next);
        seen.add(next);
      });
    }
  }
  return { edges, nodes };
}
