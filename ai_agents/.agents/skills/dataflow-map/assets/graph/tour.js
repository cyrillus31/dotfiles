// A tour follows authored question-answer steps. Nested steps retain their owner in the root sequence.
function planWalkthrough(scenario, graphs) {
  const stops = [];
  function add(sequence, graphId, path, parent, focusPath, ancestors) {
    if (ancestors.has(graphId)) return;
    const graph = graphs[graphId];
    const nextAncestors = new Set(ancestors).add(graphId);
    const scope = focusPath && graph.nodes.some((node) => node.paths?.includes(focusPath));
    for (const [index, item] of sequence.entries()) {
      const node = graph.nodes.find((candidate) => candidate.id === item.node);
      if (scope && node && !node.paths?.includes(focusPath)) continue;
      const rootStep = parent?.rootStep ?? index;
      const depth = path.length;
      const kind = depth === 0 ? "network" : depth === 1 ? "data" : "code";
      const activePath = item.path ?? focusPath;
      stops.push({ ...item, focusPath: activePath, path, rootStep, kind, parent });
      if (item.drill === false) continue;
      if (node?.detail && graphs[node.detail]?.sequence) {
        const owner = { rootStep, label: node.label, question: item.question };
        add(graphs[node.detail].sequence, node.detail, [...path, node.id], owner, activePath, nextAncestors);
      }
    }
  }
  add(scenario.sequence, scenario.graph, [], null, undefined, new Set());
  return stops;
}

function matchWalkthroughStop(stop, otherStops) {
  if (!stop.node) return undefined;
  const candidates = otherStops.filter((item) => item.node === stop.node && item.kind === stop.kind
    && item.path.join("/") === stop.path.join("/"));
  const scoped = candidates.filter((item) => item.focusPath === stop.focusPath);
  if (scoped.length === 1) return scoped[0];
  if (candidates.length === 1 && (!stop.focusPath || !candidates[0].focusPath)) return candidates[0];
  return undefined;
}
