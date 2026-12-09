// A tour follows authored question-answer steps. Nested steps retain their owner in the root sequence.
function planWalkthrough(scenario, graphs, level) {
  const stops = [];
  function add(sequence, graphId, path, parentStep, focusPath, ancestors) {
    if (ancestors.has(graphId)) return;
    const graph = graphs[graphId];
    const nextAncestors = new Set(ancestors).add(graphId);
    const scope = focusPath && graph.nodes.some((node) => node.paths?.includes(focusPath));
    for (const [index, item] of sequence.entries()) {
      const node = graph.nodes.find((candidate) => candidate.id === item.node);
      if (scope && node && !node.paths?.includes(focusPath)) continue;
      const rootStep = parentStep ?? index;
      const depth = path.length;
      const kind = depth === 0 ? "network" : depth === 1 ? "data" : "code";
      const activePath = item.path ?? focusPath;
      if (level === "all" || level === kind) stops.push({ ...item, focusPath: activePath, path, rootStep, kind });
      if (level === "network" || item.drill === false) continue;
      if (node?.detail && graphs[node.detail]?.sequence) {
        add(graphs[node.detail].sequence, node.detail, [...path, node.id], rootStep, activePath, nextAncestors);
      }
    }
  }
  add(scenario.sequence, scenario.graph, [], null, undefined, new Set());
  return stops;
}
