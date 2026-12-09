const httpOperation = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT) (\S+)$/;

function compareGraphChangeRows(beforeGraphs, afterGraphs, root, initialPath = []) {
  const rows = [];
  const visited = new Set();
  const emitted = new Set();
  function record(group, state, label, before, after, path, selection) {
    const key = JSON.stringify([group, state, label, before, after]);
    if (emitted.has(key)) return;
    emitted.add(key);
    rows.push({ group, state, label, before, after, path, selection });
  }
  function fields(before, after, context, action) {
    for (const name of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
      const old = before && Object.hasOwn(before, name) ? before[name] : undefined;
      const current = after && Object.hasOwn(after, name) ? after[name] : undefined;
      if (old === current) continue;
      action(old === undefined ? "added" : current === undefined ? "removed" : "changed",
        context + " · " + name, old, current);
    }
  }
  function sampleFields(payload) {
    try {
      const value = JSON.parse(payload?.text);
      const first = Array.isArray(value) ? value[0] : value;
      if (!first || typeof first !== "object" || Array.isArray(first)) return null;
      return Object.fromEntries(Object.entries(first).map(([name, field]) =>
        [name, field === null ? "null" : Array.isArray(field) ? "array" : typeof field]));
    } catch {
      return null;
    }
  }
  function visit(id, path) {
    if (visited.has(id)) return;
    visited.add(id);
    const before = beforeGraphs[id];
    const after = afterGraphs[id];
    for (const type of ["nodes", "edges"]) {
      const oldById = new Map((before?.[type] ?? []).map((item) => [item.id, item]));
      const newById = new Map((after?.[type] ?? []).map((item) => [item.id, item]));
      for (const id of new Set([...oldById.keys(), ...newById.keys()])) {
        const old = oldById.get(id);
        const current = newById.get(id);
        const item = current ?? old;
        const selection = (type === "edges" ? "e:" : "n:") + item.id;
        const labelFor = (nodeId, graph) => graph?.nodes.find((node) => node.id === nodeId)?.label ?? nodeId;
        const callLabel = type === "edges"
          ? item.label + " · " + labelFor(item.from, current ? after : before) + " → " + labelFor(item.to, current ? after : before)
          : item.label;
        const group = type === "edges" ? "Calls and transfers" : item.kind === "endpoint" ? "Endpoints"
          : item.kind === "database" || item.kind === "queue" || item.kind === "topic" ? "Storage in this flow" : "Other nodes and code";
        const add = (category, state, title, previous, next) => record(category, state, title, previous, next, path, selection);
        if (!old || !current) {
          add(group, old ? "removed" : "added", callLabel, old?.label, current?.label);
        } else {
          const from = httpOperation.exec(old.label);
          const to = httpOperation.exec(current.label);
          if (from && to && from[1] !== to[1]) add("Endpoints", "changed", "HTTP method · " + to[2], old.label, current.label);
          else if (old.label !== current.label) add(group, "changed", callLabel, old.label, current.label);
          if (Boolean(old.deprecated) !== Boolean(current.deprecated)) {
            add(group, "changed", callLabel + " · deprecation",
              old.deprecated ? "Deprecated" : "Active", current.deprecated ? "Deprecated" : "Active");
          }
          if (old.code?.source !== current.code?.source) {
            add("Other nodes and code", "changed", callLabel + " · code excerpt", old.code?.source, current.code?.source);
          }
        }
        for (const [key, title] of [["request", "Request"], ["response", "Response"], ["schema", "Data shape"]]) {
          const left = old?.[key];
          const right = current?.[key];
          if (!left && !right) continue;
          const context = item.label + " · " + title;
          const emit = (...args) => add("Data fields", ...args);
          const state = !old ? "added" : !current ? "removed" : "changed";
          if ((left?.fields || !old) && (right?.fields || !current)) {
            fields(left?.fields, right?.fields, context, emit);
          } else {
            const leftExample = sampleFields(left);
            const rightExample = sampleFields(right);
            if (leftExample && rightExample) fields(leftExample, rightExample, context + " example", emit);
          }
          if (left && right && left.format !== right.format) emit("changed", context + " format", left.format, right.format);
          if (left?.text !== right?.text) emit(state, context + " example", left?.text, right?.text);
        }
        for (const detail of new Set([current?.detail, old?.detail].filter(Boolean))) {
          visit(detail, [...path, { node: item.id, graph: detail }]);
        }
      }
    }
  }
  visit(root, initialPath);
  return rows;
}

function compareDatabaseRows(before, after) {
  if (!before || !after) return [];
  const group = "Database tables and columns · whole review";
  const rows = [];
  const columnsChanged = [];
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = Object.hasOwn(before, name) ? before[name] : undefined;
    const current = Object.hasOwn(after, name) ? after[name] : undefined;
    const evidence = (current ?? old).evidence;
    if (!old || !current) {
      const columns = (table) => table && Object.entries(table.columns).map(([column, type]) => column + " · " + type).join("\n");
      rows.push({ group, state: old ? "removed" : "added", label: name, before: columns(old), after: columns(current), evidence });
      continue;
    }
    for (const field of new Set([...Object.keys(old.columns), ...Object.keys(current.columns)])) {
      const left = Object.hasOwn(old.columns, field) ? old.columns[field] : undefined;
      const right = Object.hasOwn(current.columns, field) ? current.columns[field] : undefined;
      if (left === right) continue;
      columnsChanged.push({ group, state: left === undefined ? "added" : right === undefined ? "removed" : "changed",
        label: name + "." + field, before: left, after: right, evidence });
    }
  }
  return rows.concat(columnsChanged);
}
