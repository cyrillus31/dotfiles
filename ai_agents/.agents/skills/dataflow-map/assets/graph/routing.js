function crossesBox(start, end, box) {
  let enter = 0;
  let leave = 1;
  for (const [axis, lower, upper] of [["x", "x1", "x2"], ["y", "y1", "y2"]]) {
    const delta = end[axis] - start[axis];
    if (!delta) {
      if (start[axis] <= box[lower] || start[axis] >= box[upper]) return false;
      continue;
    }
    const first = (box[lower] - start[axis]) / delta;
    const second = (box[upper] - start[axis]) / delta;
    enter = Math.max(enter, Math.min(first, second));
    leave = Math.min(leave, Math.max(first, second));
    if (enter >= leave) return false;
  }
  return true;
}

// Use the shortest visible path along padded rectangle corners.
function routeAroundNodes(start, end, obstacles) {
  const clear = (from, to) => obstacles.every((box) => !crossesBox(from, to, box));
  if (clear(start, end)) return [];

  const points = [start, end, ...obstacles.flatMap(({x1, y1, x2, y2}) =>
    [{x: x1, y: y1}, {x: x1, y: y2}, {x: x2, y: y1}, {x: x2, y: y2}])];
  const distances = points.map(() => Infinity);
  const previous = points.map(() => -1);
  const pending = new Set(points.keys());
  distances[0] = 0;
  while (pending.size) {
    let index = -1;
    for (const candidate of pending) {
      if (index < 0 || distances[candidate] < distances[index]) index = candidate;
    }
    if (index === 1 || distances[index] === Infinity) break;
    pending.delete(index);
    for (const next of pending) {
      const dx = points[next].x - points[index].x;
      const dy = points[next].y - points[index].y;
      const distance = distances[index] + Math.hypot(dx, dy);
      if (distance >= distances[next] || !clear(points[index], points[next])) continue;
      distances[next] = distance;
      previous[next] = index;
    }
  }
  const bends = [];
  for (let index = previous[1]; index > 0; index = previous[index]) bends.unshift(points[index]);
  return bends;
}

function segmentStyles(start, end, bends) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (!length || !bends.length) return { "curve-style": "straight" };
  return {
    "curve-style": "segments",
    "edge-distances": "node-position",
    "segment-weights": bends.map(({x, y}) => ((x - start.x) * dx + (y - start.y) * dy) / length ** 2).join(" "),
    "segment-distances": bends.map(({x, y}) => ((y - start.y) * dx - (x - start.x) * dy) / length).join(" "),
  };
}
