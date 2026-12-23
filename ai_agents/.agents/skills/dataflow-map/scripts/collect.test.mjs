import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { candidates, fromKnowledgeGraph, recordedTrace, contractChanges } from "./collect.mjs";
import { layoutGraph, sharedPositions, layoutBounds } from "../assets/graph/layout.js";
import { readMapInput } from "./graph-input.mjs";
import { validateGraphMap, renderGraphMap } from "./graph-format.mjs";

const example = JSON.parse(await readFile(new URL("../examples/shipment-graph.json", import.meta.url), "utf8"));
const call = ["ship", "12", "CALLS", "save", "storage.go", "41", ""];
const http = ["ship", "12", "HTTP_CALLS", "/deliveries", "", "0", "POST"];
const source = rows => candidates({ rows }, "orders.go", "ship", "example-head");
const trace = { traceID: "example-request", processes: { api: { serviceName: "Checkout" } },
  spans: [
    { traceID: "example-request", spanID: "child", processID: "api", duration: 1800, startTime: 3000,
      references: [{ refType: "CHILD_OF", traceID: "example-request", spanID: "parent" }] },
    { traceID: "example-request", spanID: "parent", processID: "api", duration: 5100, startTime: 1000,
      operationName: "private-operation", tags: [{ key: "http.url", value: "private-address" },
        { key: "http.request.method", value: "POST" }, { key: "http.route", value: "/shipments" }] },
  ] };

test("candidate graphs are reproducible, scoped, and omit Python built-ins", () => {
  const graph = source([call, http, call, ["ship", "12", "CALLS", "len", "<python-builtins>", "1"],
    ["other", "1", "CALLS", "unused", "unused.go", "2"]]);
  assert.deepEqual(graph, source([http, call]));
  assert.equal(graph.edges.length, 2);
  assert.ok(graph.nodes.some(node => node.label === "POST /deliveries"));
  assert.throws(() => candidates({ rows: [], has_more: true }), /Incomplete/);
  assert.throws(() => source([]), /No candidate/);
});

test("Understand Anything imports only forward calls with source locations", () => {
  const graph = fromKnowledgeGraph({
    nodes: [{ id: "a", name: "ship", filePath: "orders.go", lineRange: [12, 19] },
      { id: "b", name: "save", filePath: "storage.go", lineRange: [41, 46] }],
    edges: [{ source: "a", target: "b", type: "calls", direction: "forward" },
      { source: "a", target: "a", type: "calls", direction: "backward" },
      { source: "a", target: "a", type: "imports", direction: "forward" }],
  }, "orders.go", "ship");
  assert.deepEqual(graph.edges, source([call]).edges);
});

test("a trace preserves recorded parents, start offsets and duration without raw request values", () => {
  const graph = recordedTrace({ data: [trace] });
  assert.equal(graph.nodes[0].label, "Checkout\nPOST /shipments");
  assert.match(graph.nodes[1].description, /2 ms.*1.8 ms/);
  assert.doesNotMatch(JSON.stringify(graph), /private-/);
  assert.equal(graph.edges[0].from, graph.nodes[0].id);
  assert.equal(graph.edges[0].to, graph.nodes[1].id);
  const partial = recordedTrace({ ...trace, spans: trace.spans.slice(0, 1) });
  assert.equal(partial.edges.length, 0);
  assert.match(partial.description, /Missing parents/);
});

test("recorded operations from distinct requests cannot be joined by matching span IDs", () => {
  const input = { data: [trace, { traceID: "another-request" }] };
  assert.throws(() => recordedTrace(input), /Select exactly/);
  assert.deepEqual(recordedTrace(input, trace.traceID), recordedTrace(trace));
  assert.throws(() => recordedTrace({ ...trace, traceID: "another-request" }), /mixed/);
  const other = structuredClone(trace);
  other.spans[0].references[0].traceID = "another-request";
  assert.equal(recordedTrace(other).edges.length, 0);
});

test("the contract report keeps the operation, severity and explanation and drops host paths", () => {
  const result = contractChanges("Checkout", [{ id: "endpoint-added", level: 1, operation: "POST", path: "/shipments",
    text: "endpoint added", revisionSource: { file: "host-path" } }]);
  assert.deepEqual(result.changes, [{ rule: "endpoint-added", severity: "Info", operation: "POST /shipments", text: "endpoint added" }]);
  assert.throws(() => contractChanges("Checkout", {}), /oasdiff/);
});

test("a comparison reserves space for old and new nodes, including optional layout coordinates", () => {
  const graph = layoutGraph(example.base.graphs.shipment, example.graphs.shipment);
  const positions = sharedPositions(graph, []);
  assert.ok(positions["n:dispatch-worker"] && positions["n:post-shipment"]);
  assert.equal(new Set(graph.nodes.map(node => node.id)).size, graph.nodes.length);
  const partial = { browser: { x: 42, y: 51 } };
  assert.deepEqual(sharedPositions(graph, [], partial), positions);
  const complete = Object.fromEntries(graph.nodes.map((node, i) => [node.id, { x: 320 * i, y: 0 }]));
  const manual = sharedPositions(graph, [], complete);
  assert.deepEqual(manual["n:browser"], complete.browser);
  assert.ok(layoutBounds(manual).w > 320);
});

test("imported evidence is local to a snapshot and cannot enter the verified walkthrough", async t => {
  const folder = await mkdtemp(join(tmpdir(), "dataflow-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const map = structuredClone(example);
  map.graphs.discovery = "discovery.json";
  map.graphs.shipment.nodes[2].insights = ["discovery"];
  map.contracts = ["contracts.json"];
  map.layout = "positions.json";
  for (const [name, value] of Object.entries({ map, discovery: source([call]),
    contracts: contractChanges("Checkout", []), positions: {} })) {
    await writeFile(join(folder, name + ".json"), JSON.stringify(value));
  }
  const expanded = await readMapInput(folder);
  assert.match(await renderGraphMap(expanded), /Codebase Memory/);
  const script = await readFile(new URL("../assets/graph/tour.js", import.meta.url), "utf8");
  const plan = runInNewContext(script + "\nplanWalkthrough");
  assert.deepEqual(plan(expanded.scenarios[0], expanded.graphs), plan(example.scenarios[0], example.graphs));
  expanded.graphs.shipment.nodes[2].detail = "discovery";
  assert.throws(() => validateGraphMap(expanded), /use insights/);
  expanded.graphs.shipment.nodes[2].detail = "create-shipment";
  expanded.graphs.shipment.nodes[2].insights = ["missing"];
  assert.throws(() => validateGraphMap(expanded), /unknown reference/);
});
