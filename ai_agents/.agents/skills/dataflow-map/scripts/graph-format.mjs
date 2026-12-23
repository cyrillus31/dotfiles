import { readFile } from "node:fs/promises";

const kinds = new Set([
  "service", "client", "endpoint", "worker", "database", "queue",
  "topic", "handler", "transform", "replica", "external",
]);
const identifier = /^[a-z0-9][a-z0-9-]*$/;

function check(condition, path, message) {
  if (!condition) throw new Error(`${path}: ${message}`);
}

function record(value, path) {
  check(value && typeof value === "object" && !Array.isArray(value), path, "expected an object");
}

function text(value, path) {
  check(typeof value === "string" && value.trim(), path, "expected nonempty text");
}

function named(value, path, keys) {
  record(value, path);
  for (const key of keys) text(value[key], `${path}.${key}`);
}

function list(value, path) {
  check(Array.isArray(value), path, "expected an array");
}

function id(value, path, seen) {
  check(typeof value === "string" && identifier.test(value), path, "expected a lowercase ID with digits or hyphens");
  check(!seen.has(value), path, `duplicate ID ${value}`);
  seen.add(value);
}

function optionalText(value, path) {
  if (value !== undefined) text(value, path);
}

function reference(value, allowed, path) {
  check(typeof value === "string" && allowed.has(value), path, `unknown reference ${value}`);
}

function payload(value, path) {
  if (value === undefined) return;
  named(value, path, ["format", "text"]);
  if (value.fields !== undefined) validateFields(value.fields, `${path}.fields`);
}

function validateFields(value, path) {
  record(value, path);
  for (const [name, definition] of Object.entries(value)) {
    text(name, `${path} name`);
    text(definition, `${path}.${name}`);
  }
}

function validateDeprecation(item, path) {
  if (item.deprecated !== undefined) check(typeof item.deprecated === "boolean", `${path}.deprecated`, "expected a boolean");
}

function evidence(value, path) {
  if (value === undefined) return;
  list(value, path);
  for (const [index, item] of value.entries()) {
    const where = `${path}[${index}]`;
    named(item, where, ["label"]);
    if (item.url === undefined) continue;
    text(item.url, `${where}.url`);
    const url = URL.canParse(item.url) && new URL(item.url);
    check(url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password,
      `${where}.url`, "expected an HTTP or HTTPS URL without credentials");
  }
}

function validateGraph(graph, path, graphIds) {
  record(graph, path);
  if (graph.kind !== undefined) {
    check(["candidates", "trace"].includes(graph.kind), path + ".kind", "unknown evidence kind");
    named(graph, path, ["problem", "description"]);
  }
  list(graph.nodes, `${path}.nodes`);
  list(graph.edges, `${path}.edges`);
  optionalText(graph.problem, `${path}.problem`);
  const nodeIds = new Set();
  const parents = new Map();
  for (const [index, node] of graph.nodes.entries()) {
    const where = `${path}.nodes[${index}]`;
    named(node, where, ["label", "kind"]);
    id(node.id, `${where}.id`, nodeIds);
    check(kinds.has(node.kind), `${where}.kind`, `unknown node kind ${node.kind}`);
    optionalText(node.description, `${where}.description`);
    optionalText(node.problem, `${where}.problem`);
    validateDeprecation(node, where);
    if (node.paths !== undefined) {
      list(node.paths, `${where}.paths`);
      for (const value of node.paths) text(value, `${where}.paths`);
    }
    if (node.parent !== undefined) parents.set(node.id, node.parent);
    if (node.detail !== undefined) reference(node.detail, graphIds, `${where}.detail`);
    if (node.code !== undefined) named(node.code, `${where}.code`, ["language", "source", "why"]);
    payload(node.schema, `${where}.schema`);
    evidence(node.evidence, `${where}.evidence`);
  }
  for (const [node, parent] of parents) {
    reference(parent, nodeIds, `${path}.nodes.${node}.parent`);
    const ancestors = new Set([node]);
    for (let next = parent; next !== undefined; next = parents.get(next)) {
      check(!ancestors.has(next), `${path}.nodes.${node}.parent`, "cyclic parent relationship");
      ancestors.add(next);
    }
  }
  const usedIds = new Set(nodeIds);
  for (const [index, edge] of graph.edges.entries()) {
    const where = `${path}.edges[${index}]`;
    named(edge, where, ["label"]);
    optionalText(edge.problem, `${where}.problem`);
    validateDeprecation(edge, where);
    id(edge.id, `${where}.id`, usedIds);
    reference(edge.from, nodeIds, `${where}.from`);
    reference(edge.to, nodeIds, `${where}.to`);
    if (edge.step !== undefined) check(Number.isSafeInteger(edge.step) && edge.step > 0, `${where}.step`, "expected a positive sequence number");
    evidence(edge.evidence, `${where}.evidence`);
    payload(edge.request, `${where}.request`);
    payload(edge.response, `${where}.response`);
  }
  if (graph.sequence !== undefined) validateSequence(graph.sequence, `${path}.sequence`, nodeIds);
}

function validateSequence(sequence, path, nodeIds) {
  list(sequence, path);
  check(sequence.length, path, "expected at least one step");
  for (const [index, step] of sequence.entries()) {
    const where = `${path}[${index}]`;
    named(step, where, ["question", "answer"]);
    if (step.terms !== undefined) validateFields(step.terms, `${where}.terms`);
    if (step.example !== undefined) {
      list(step.example, `${where}.example`);
      for (const [index, state] of step.example.entries()) {
        const location = `${where}.example[${index}]`;
        named(state, location, ["address", "format", "text"]);
        evidence(state.evidence, `${location}.evidence`);
      }
    }
    if (step.failure !== undefined) named(step.failure, `${where}.failure`, ["attempt", "outcome"]);
    optionalText(step.path, `${where}.path`);
    if (step.drill !== undefined) check(typeof step.drill === "boolean", `${where}.drill`, "expected a boolean");
    if (step.node !== undefined) reference(step.node, nodeIds, `${where}.node`);
    if (step.check !== undefined) {
      named(step.check, `${where}.check`, ["question", "answer"]);
      optionalText(step.check.explanation, `${where}.check.explanation`);
      list(step.check.choices, `${where}.check.choices`);
      check(step.check.choices.length >= 2 && new Set(step.check.choices).size === step.check.choices.length,
        `${where}.check.choices`, "provide at least two distinct options");
      for (const choice of step.check.choices) text(choice, `${where}.check.choices`);
      check(step.check.choices.includes(step.check.answer), `${where}.check.answer`, "must match a choice");
    }
  }
}

function validateSnapshot(snapshot, root) {
  record(snapshot, root);
  if (snapshot.tables !== undefined) {
    record(snapshot.tables, `${root}.tables`);
    for (const [name, table] of Object.entries(snapshot.tables)) {
      const path = `${root}.tables.${name}`;
      text(name, `${root}.tables name`);
      record(table, path);
      validateFields(table.columns, `${path}.columns`);
      evidence(table.evidence, `${path}.evidence`);
      if (table.columnEvidence !== undefined) {
        record(table.columnEvidence, path + ".columnEvidence");
        for (const [column, sources] of Object.entries(table.columnEvidence)) {
          check(Object.hasOwn(table.columns, column), path, "unknown column " + column);
          evidence(sources, path + ".columnEvidence." + column);
        }
      }
    }
  }
  record(snapshot.graphs, `${root}.graphs`);
  list(snapshot.scenarios, `${root}.scenarios`);
  const graphIds = new Set();
  for (const graphId of Object.keys(snapshot.graphs)) id(graphId, `${root}.graphs`, graphIds);
  for (const [graphId, graph] of Object.entries(snapshot.graphs)) {
    const path = `${root}.graphs.${graphId}`;
    validateGraph(graph, path, graphIds);
    for (const node of graph.nodes) {
      const key = path + ".nodes." + node.id;
      if (node.detail) check(!snapshot.graphs[node.detail]?.kind, key, "use insights for evidence graphs");
      if (node.insights === undefined) continue;
      list(node.insights, key + ".insights");
      for (const target of node.insights) {
        reference(target, graphIds, key + ".insights");
        check(!graph.kind && ["trace", "candidates"].includes(snapshot.graphs[target]?.kind),
          key + ".insights", "expected a trace or candidate graph");
      }
    }
  }
  const scenarioIds = new Set();
  for (const [index, scenario] of snapshot.scenarios.entries()) {
    const where = `${root}.scenarios[${index}]`;
    named(scenario, where, ["title", "goal"]);
    id(scenario.id, `${where}.id`, scenarioIds);
    reference(scenario.graph, graphIds, `${where}.graph`);
    check(!snapshot.graphs[scenario.graph].kind, where, "attach evidence to a node with insights");
    optionalText(scenario.problem, `${where}.problem`);
    optionalText(scenario.example, `${where}.example`);
    optionalText(scenario.takeaway, `${where}.takeaway`);
    const graphNodes = new Set(snapshot.graphs[scenario.graph].nodes.map((node) => node.id));
    validateSequence(scenario.sequence, `${where}.sequence`, graphNodes);
    for (const edge of snapshot.graphs[scenario.graph].edges) {
      if (edge.step !== undefined) check(edge.step <= scenario.sequence.length, `${where}.graph.${edge.id}.step`, "no matching sequence step");
    }
  }
}

export function validateGraphMap(map) {
  named(map, "map", ["title"]);
  check(map.version === 2, "map.version", "expected version 2");
  optionalText(map.description, "map.description");
  optionalText(map.problem, "map.problem");
  optionalText(map.coverage, "map.coverage");
  if (map.revisions !== undefined) {
    list(map.revisions, "map.revisions");
    for (const [i, revision] of map.revisions.entries()) {
      const path = `map.revisions[${i}]`;
      named(revision, path, ["label", "base", "head"]);
      optionalText(revision.author, path + ".author");
      evidence([{ label: revision.label, url: revision.url }], path + ".source");
    }
  }
  validateSnapshot(map, "map");
  if (map.contracts !== undefined) {
    check(map.base, "map.contracts", "a contract comparison needs two snapshots");
    list(map.contracts, "map.contracts");
    for (const report of map.contracts) {
      named(report, "contract", ["label"]);
      list(report.changes, "contract.changes");
      for (const change of report.changes) named(change, "contract change", ["rule", "operation", "text", "severity"]);
    }
  }
  if (map.layout !== undefined) {
    record(map.layout, "map.layout");
    for (const [graph, positions] of Object.entries(map.layout)) {
      record(positions, graph);
      for (const [id, point] of Object.entries(positions)) {
        check(Number.isFinite(point?.x) && Number.isFinite(point?.y), graph + "." + id, "expected x and y coordinates");
      }
    }
  }
  if (map.base !== undefined) {
    validateSnapshot(map.base, "map.base");
    for (const [snapshot, other] of [[map, map.base], [map.base, map]]) {
      if (snapshot.absentScenarios === undefined) continue;
      record(snapshot.absentScenarios, "absentScenarios");
      for (const [id, sources] of Object.entries(snapshot.absentScenarios)) {
        check(!snapshot.scenarios.some(item => item.id === id) && other.scenarios.some(item => item.id === id),
          "absentScenarios", "expected a use case mapped only in the other revision");
        evidence(sources, "absentScenarios." + id);
        check(sources?.length, "absentScenarios." + id, "provide evidence of absence");
      }
    }
    const oldScenarios = new Map(map.base.scenarios.map((scenario) => [scenario.id, scenario.graph]));
    for (const scenario of map.scenarios) {
      check(!oldScenarios.has(scenario.id) || oldScenarios.get(scenario.id) === scenario.graph,
        `map.scenarios.${scenario.id}.graph`, "reuse the root graph ID across revisions");
    }
    for (const [graphId, graph] of Object.entries(map.graphs)) {
      const before = map.base.graphs[graphId];
      if (!before) continue;
      check(!graph.kind && !before.kind, graphId, "use a separate evidence graph ID for each snapshot");
      const oldNodes = new Map(before.nodes.map((node) => [node.id, node]));
      const oldEdges = new Map(before.edges.map((edge) => [edge.id, edge]));
      for (const node of graph.nodes) {
        const old = oldNodes.get(node.id);
        check(!old || old.parent === node.parent, `map.graphs.${graphId}.nodes.${node.id}.parent`,
          "use a new ID when a node moves to a different group");
      }
      const occupiedIds = new Set([...oldNodes.keys(), ...graph.nodes.map((node) => node.id)]);
      for (const edge of [...before.edges, ...graph.edges]) {
        check(!occupiedIds.has(edge.id), `map.graphs.${graphId}.edges.${edge.id}`,
          "node and edge IDs must be distinct across both revisions");
      }
      for (const edge of graph.edges) {
        const old = oldEdges.get(edge.id);
        check(!old || (old.from === edge.from && old.to === edge.to), `map.graphs.${graphId}.edges.${edge.id}`,
          "use a new ID for a call with different endpoints");
      }
    }
  }
  check(map.scenarios.length || map.base?.scenarios.length, "map.scenarios", "expected a scenario in at least one revision");
}

export async function renderGraphMap(map, { liveVersion } = {}) {
  validateGraphMap(map);
  const [template, library, script, styles, tour, routing, live, changes, layout] = await Promise.all([
    "interface/page.html", "vendor/cytoscape-3.35.1.min.js", "graph/viewer.js", "interface/theme.css",
    "graph/tour.js", "graph/routing.js", "interface/live.js", "graph/changes.js", "graph/layout.js",
  ].map((name) => readFile(new URL(`../assets/${name}`, import.meta.url), "utf8")));
  const data = JSON.stringify(map).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  let page = template;
  if (liveVersion && map.revisions?.some(revision => revision.url)) {
    const port = Number(process.env.MAP_CHECK_PORT ?? 8768);
    check(Number.isInteger(port) && port > 0 && port <= 65535, "MAP_CHECK_PORT", "invalid port");
    const origin = "http://127.0.0.1:" + port;
    page = page.replace("connect-src 'self'", "connect-src 'self' " + origin)
      .replace('id="check-revisions"', 'id="check-revisions" data-origin="' + origin + '"');
  }
  return page.replace(/<!-- GRAPH_DATA -->|\/\* (?:CYTOSCAPE_BUNDLE|GRAPH_SCRIPT|GRAPH_STYLES|TOUR_SCRIPT|ROUTING_SCRIPT|LIVE_SCRIPT|CHANGES_SCRIPT) \*\//g, (marker) => ({
    "<!-- GRAPH_DATA -->": data,
    "/* CYTOSCAPE_BUNDLE */": library,
    "/* GRAPH_SCRIPT */": script,
    "/* GRAPH_STYLES */": styles,
    "/* TOUR_SCRIPT */": tour,
    "/* ROUTING_SCRIPT */": layout + "\n" + routing,
    "/* CHANGES_SCRIPT */": changes,
    "/* LIVE_SCRIPT */": liveVersion ? "const liveVersion = " + JSON.stringify(liveVersion) + ";\n" + live : "",
  })[marker]);
}
