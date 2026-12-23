function layoutGraph(before, after) {
  const union = key => [...new Map([...(before?.[key] ?? []), ...(after?.[key] ?? [])]
    .map(item => [item.id, item])).values()];
  return { kind: after?.kind ?? before?.kind, nodes: union("nodes"), edges: union("edges") };
}

function layoutPositions(graph, sequence) {
  const nodes = graph.nodes;
  const caller = graph.edges[0]?.from;
  if (graph.kind === "candidates" && nodes.length > 5 && graph.edges.every(edge => edge.from === caller)) {
    const targets = nodes.filter(node => node.id !== caller);
    const points = { ["n:" + caller]: { x: 0, y: 0 } };
    targets.forEach((node, index) => {
      const column = index % 2;
      const rows = Math.ceil((targets.length - column) / 2);
      points["n:" + node.id] = { x: column ? 330 : -330, y: (Math.floor(index / 2) - (rows - 1) / 2) * 105 };
    });
    return points;
  }
  const parentIds = new Set(nodes.map((node) => node.parent));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const top = (item) => {
    while (item.parent) item = byId.get(item.parent);
    return item;
  };
  const lanes = new Map(nodes.filter((node) => !node.parent).map((node) => [node.id, []]));
  for (const node of nodes) {
    if (!parentIds.has(node.id)) lanes.get(top(node).id).push(node);
  }
  if ([...lanes.values()].some((lane) => lane.length > 1)) {
    const rows = Math.max(...[...lanes.values()].map((lane) => lane.length));
    return Object.fromEntries([...lanes.values()].flatMap((lane, column) =>
      lane.map((node, row) => ["n:" + node.id, {
        x: 335 * column, y: 103 * (row + (rows - lane.length) / 2),
      }])));
  }
  const order = new Map(sequence.map((item, index) => [item.node, index]));
  const rank = new Map(nodes.map((node) => [node.id, 0]));
  const incoming = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) {
    if (edge.from === edge.to) continue;
    outgoing.get(edge.from).push(edge.to);
    incoming.set(edge.to, incoming.get(edge.to) + 1);
  }
  const ready = nodes.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
  const placed = new Set();
  for (let index = 0; index < ready.length; index += 1) {
    const nodeId = ready[index];
    placed.add(nodeId);
    for (const target of outgoing.get(nodeId)) {
      rank.set(target, Math.max(rank.get(target), rank.get(nodeId) + 1));
      incoming.set(target, incoming.get(target) - 1);
      if (incoming.get(target) === 0) ready.push(target);
    }
  }
  const cyclic = nodes.filter((node) => !placed.has(node.id));
  cyclic.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  cyclic.forEach((node, index) => rank.set(node.id, Math.max(rank.get(node.id), index)));
  const occupied = new Map();
  const laneRows = new Map();
  const positions = Object.create(null);
  const placements = [];
  for (const node of nodes) {
    if (parentIds.has(node.id)) continue;
    const lane = top(node);
    const group = lane.id === node.id && node.kind !== "service" ? "" : lane.id;
    const column = rank.get(node.id);
    const key = group + ":" + column;
    const row = occupied.get(key) ?? 0;
    occupied.set(key, row + 1);
    laneRows.set(group, Math.max(row + 1, laneRows.get(group) ?? 0));
    placements.push({ node, group, column, row });
  }
  const starts = new Map();
  let topRow = 0;
  for (const [group, rows] of laneRows) {
    starts.set(group, topRow);
    topRow += rows + 1;
  }
  for (const { node, group, column, row } of placements) {
    positions["n:" + node.id] = { x: 335 * column, y: 107 * (starts.get(group) + row) };
  }
  return positions;
}

function sharedPositions(graph, sequence, preset) {
  const parents = new Set(graph.nodes.map(node => node.parent));
  const leaves = graph.nodes.filter(node => !parents.has(node.id));
  const points = preset && leaves.every(node => Object.hasOwn(preset, node.id))
    ? Object.fromEntries(leaves.map(node => ["n:" + node.id, preset[node.id]]))
    : layoutPositions(graph, sequence);
  // A service may have children on only one side of a comparison.
  for (const node of graph.nodes) {
    if (node.parent && !points["n:" + node.parent] && points["n:" + node.id]) {
      points["n:" + node.parent] = points["n:" + node.id];
    }
  }
  return points;
}

function layoutBounds(positions) {
  const points = Object.values(positions);
  const x = points.map(point => point.x);
  const y = points.map(point => point.y);
  const x1 = Math.min(...x) - 145, x2 = Math.max(...x) + 145;
  const y1 = Math.min(...y) - 105, y2 = Math.max(...y) + 80;
  return { x1, x2, y1, y2, w: x2 - x1, h: y2 - y1 };
}

if (typeof module !== "undefined") module.exports = { layoutGraph, sharedPositions, layoutBounds };
