import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { renderGraphMap, validateGraphMap } from "./graph-format.mjs";
import { readMapInput } from "./graph-input.mjs";

const example = JSON.parse(await readFile(new URL("../examples/shipment-graph.json", import.meta.url), "utf8"));
const tourSource = await readFile(new URL("../assets/graph/tour.js", import.meta.url), "utf8");
const planWalkthrough = runInNewContext(tourSource + "\nplanWalkthrough");
const matchWalkthroughStop = runInNewContext(tourSource + "\nmatchWalkthroughStop");

test("the review renders both snapshots without external resources", async () => {
  const page = await renderGraphMap(example);
  assert.equal(page, await renderGraphMap(example));
  assert.doesNotMatch(page, /<(script|link)\b[^>]*(src|href)=/);
  const [, data] = page.match(/id="graph-data"[^>]*>([^<]*)<\/script>/);
  assert.deepEqual(JSON.parse(data), example);
});

test("existing-system graphs are valid without a base snapshot", () => {
  const map = structuredClone(example);
  delete map.base;
  assert.doesNotThrow(() => validateGraphMap(map));
});

test("drill targets and step references must resolve in the same revision", () => {
  const map = structuredClone(example);
  map.graphs.shipment.nodes[2].detail = "absent";
  assert.throws(() => validateGraphMap(map), /detail: unknown reference absent/);
  map.graphs.shipment.nodes[2].detail = "create-shipment";
  map.base.scenarios[0].sequence[0].node = "dispatch-worker";
  assert.throws(() => validateGraphMap(map), /base.*sequence.*unknown reference dispatch-worker/);
});

test("rewired arrows require a new ID so Diff can show both paths", () => {
  const map = structuredClone(example);
  map.graphs.shipment.edges[0].to = "checkout-db";
  assert.throws(() => validateGraphMap(map), /different endpoints/);
  map.graphs.shipment.edges[0].id = "submit-elsewhere";
  assert.doesNotThrow(() => validateGraphMap(map));
});

test("service grouping refuses parent cycles", () => {
  const map = structuredClone(example);
  map.graphs.shipment.nodes[1].parent = "post-shipment";
  assert.throws(() => validateGraphMap(map), /cyclic parent relationship/);
});

test("a split map produces the same page and reflects an edited graph", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "service-map-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "after"));
  const graphFile = join(folder, "after", "shipment.json");
  const caseFile = join(folder, "after", "ship-order.json");
  const oldCaseFile = join(folder, "ship-order-before.json");
  const manifest = structuredClone(example);
  manifest.scenarios = ["after/ship-order.json"];
  manifest.graphs.shipment = "after/shipment.json";
  manifest.base.scenarios = ["ship-order-before.json"];
  await Promise.all([
    writeFile(graphFile, JSON.stringify(example.graphs.shipment)),
    writeFile(caseFile, JSON.stringify(example.scenarios[0])),
    writeFile(oldCaseFile, JSON.stringify(example.base.scenarios[0])),
    writeFile(join(folder, "map.json"), JSON.stringify(manifest)),
  ]);
  const page = await renderGraphMap(await readMapInput(folder));
  assert.equal(page, await renderGraphMap(example));
  const graph = structuredClone(example.graphs.shipment);
  graph.edges.pop();
  await writeFile(graphFile, JSON.stringify(graph));
  const updated = await readMapInput(folder);
  assert.equal(updated.graphs.shipment.edges.length, example.graphs.shipment.edges.length - 1);
  assert.notEqual(await renderGraphMap(updated), page);
});

test("one walkthrough keeps every level with its owning operation", () => {
  const scenario = example.scenarios[0];
  const stops = planWalkthrough(scenario, example.graphs);
  assert.deepEqual(Array.from(stops, (stop) => stop.kind), ["network", "network", "data", "code", "code", "data", "network"]);
  const code = stops.find((stop) => stop.kind === "code");
  const data = stops.find((stop) => stop.kind === "data");
  assert.equal(code.rootStep, 1);
  assert.deepEqual(Array.from(code.path), ["post-shipment", "handler"]);
  assert.equal(code.parent.label, "create_shipment");
  assert.equal(data.parent.question, scenario.sequence[1].question);
  assert.ok(planWalkthrough(example.base.scenarios[0], example.base.graphs).every((stop) => stop.kind !== "code"));
});

test("the guided path visits each route into a shared detail graph", () => {
  const { scenarios: [scenario], graphs } = structuredClone(example);
  const persist = scenario.sequence[1];
  scenario.sequence.push({ ...persist, path: "audit-job" });
  scenario.sequence.push({ ...persist, drill: false });
  graphs["create-shipment"].nodes.push({ id: "audit", paths: ["audit-job"] });
  graphs["create-shipment"].sequence.push({ node: "audit", path: "audit-job" });
  const stops = planWalkthrough(scenario, graphs).filter((stop) => stop.kind === "data");
  assert.deepEqual(Array.from(stops, (stop) => [stop.rootStep, stop.node, stop.focusPath]),
    [[1, "handler", "save-job"], [1, "jobs", "save-job"], [3, "audit", "audit-job"]]);
});

test("a walkthrough comparison pairs only the same node and route", () => {
  const plan = (snapshot) => planWalkthrough(snapshot.scenarios[0], snapshot.graphs);
  const method = plan(example).find((step) => step.kind === "network" && step.node === "post-shipment");
  assert.match(matchWalkthroughStop(method, plan(example.base)).answer, /waits for the carrier/);
  const code = plan(example).find((step) => step.kind === "code");
  assert.equal(matchWalkthroughStop(code, plan(example.base)), undefined);
  const routeA = { ...method, focusPath: "first-path" };
  const routeB = { ...method, focusPath: "second-path" };
  assert.equal(matchWalkthroughStop(routeA, [routeB, routeA]), routeA);
  assert.equal(matchWalkthroughStop(routeA, [routeB]), undefined);
  assert.equal(matchWalkthroughStop(method, [routeA, routeB]), undefined);
});

test("an arrow can clear a node between its endpoints", async () => {
  const source = await readFile(new URL("../assets/graph/routing.js", import.meta.url), "utf8");
  const { routeAroundNodes, crossesBox } = runInNewContext(source + "\n({routeAroundNodes, crossesBox})");
  const start = {x: 0, y: 0};
  const end = {x: 100, y: 0};
  const box = {x1: 30, x2: 65, y1: -12, y2: 12};
  assert.equal(crossesBox(start, end, box), true);
  const bends = routeAroundNodes(start, end, [box]);
  assert.equal(bends.length, 2);
  const path = [start, ...bends, end];
  assert.ok(path.slice(1).every((point, index) => !crossesBox(path[index], point, box)));
  assert.equal(routeAroundNodes(start, end, [{...box, y1: 30, y2: 65}]).length, 0);
});

test("the diff reports method, call, contract field, table and column changes", async () => {
  const source = await readFile(new URL("../assets/graph/changes.js", import.meta.url), "utf8");
  const { compareGraphChangeRows, compareDatabaseRows } = runInNewContext(source + "\n({compareGraphChangeRows, compareDatabaseRows})");
  const after = structuredClone(example.graphs);
  const before = structuredClone(example.base.graphs);
  after.shipment.nodes.find((node) => node.id === "post-shipment").label = "PUT /shipments";
  before.shipment.edges[0].request.fields = { order_id: "string", previous_field: "string" };
  after.shipment.edges[0].request.fields = { order_id: "string", replacement_field: "boolean" };
  after.shipment.edges.find((edge) => edge.id === "dispatch").request.fields = { order_id: "Order ID" };
  const rows = compareGraphChangeRows(before, after, "shipment");
  assert.ok(rows.some(({before, after}) => before === "POST /shipments" && after === "PUT /shipments"));
  assert.ok(rows.some(({state, label}) => state === "removed" && label.startsWith("Call the carrier")));
  assert.ok(rows.some(({state, label}) => state === "added" && label.startsWith("Send the shipment to the carrier")));
  assert.ok(rows.some(({state, label}) => state === "removed" && label.endsWith("previous_field")));
  assert.ok(rows.some(({state, label}) => state === "added" && label.endsWith("replacement_field")));
  assert.ok(!rows.some(({label}) => label.startsWith("Submit shipment") && label.endsWith("order_id")));
  assert.ok(rows.some(({state, label}) => state === "added" && label === "Send the shipment to the carrier · Request · order_id"));
  delete before.shipment.edges[0].request.fields;
  assert.ok(!compareGraphChangeRows(before, after, "shipment")
    .some(({label}) => label === "Submit shipment · Request · order_id"));

  const tables = compareDatabaseRows(
    {"checkout.shipments": {columns: {id: "uuid", retired: "string"}}},
    {"checkout.shipments": {columns: {id: "uuid", state: "string"}}, "checkout.jobs": {columns: {id: "uuid"}}},
  );
  assert.deepEqual(Array.from(tables, (row) => [row.state, row.label]), [
    ["added", "checkout.jobs"], ["removed", "checkout.shipments.retired"], ["added", "checkout.shipments.state"],
  ]);
});

test("Diff keeps the source on each side of an operation and uses column-specific migrations", async () => {
  const source = await readFile(new URL("../assets/graph/changes.js", import.meta.url), "utf8");
  const { compareGraphChangeRows, compareDatabaseRows } = runInNewContext(source + "\n({compareGraphChangeRows, compareDatabaseRows})");
  const map = structuredClone(example);
  const before = [{ label: "checkout/routes.go:42", url: "https://example.org/old/routes.go#L42" }];
  const after = [{ label: "checkout/routes.go:51", url: "https://example.org/new/routes.go#L51" }];
  const first = map.base.graphs.shipment.edges[0];
  const second = map.graphs.shipment.edges.find(edge => edge.id === first.id);
  first.evidence = before;
  second.evidence = after;
  first.request.fields = { order_id: "integer" };
  second.request.fields = { order_id: "string" };
  const rows = compareGraphChangeRows(map.base.graphs, map.graphs, "shipment");
  const field = rows.find(row => row.label.endsWith("Request · order_id"));
  assert.equal(field.sources.before, before);
  assert.equal(field.sources.after, after);

  const migration = [{ label: "checkout/004_state.sql:1" }];
  const [column] = compareDatabaseRows(
    { jobs: { columns: {}, evidence: before } },
    { jobs: { columns: { state: "text" }, evidence: after, columnEvidence: { state: migration } } },
  );
  assert.equal(column.sources.before, undefined);
  assert.equal(column.sources.after, migration);
  second.evidence = [{ label: "unsafe URL", url: "javascript:alert(1)" }];
  assert.throws(() => validateGraphMap(map), /edges.*evidence.*url/);
});

test("a missing use case needs evidence before it can be marked absent", () => {
  const map = structuredClone(example);
  const { id } = map.scenarios[0];
  map.base.absentScenarios = { [id]: [] };
  assert.throws(() => validateGraphMap(map), /mapped only in the other revision/);
  map.base.scenarios = [];
  assert.throws(() => validateGraphMap(map), /provide evidence of absence/);
  map.base.absentScenarios[id] = [{ label: "checkout/routes.go:42" }];
  assert.doesNotThrow(() => validateGraphMap(map));
});

test("only live MR pages connect to the loopback revision checker", async () => {
  const map = structuredClone(example);
  map.revisions = [{ label: "checkout!1", base: "1234567", head: "7654321", author: "Reviewer",
    url: "https://example.org/team/checkout/-/merge_requests/1" }];
  assert.doesNotMatch(await renderGraphMap(map), /data-origin=/);
  assert.match(await renderGraphMap(map, { liveVersion: "sample" }), /data-origin="http:\/\/127\.0\.0\.1:\d+"/);
  map.revisions[0].url = "javascript:alert(1)";
  assert.throws(() => validateGraphMap(map), /revisions.*url/);
});
