import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { renderGraphMap, validateGraphMap } from "./graph-format.mjs";

const example = JSON.parse(await readFile(new URL("../examples/shipment-graph.json", import.meta.url), "utf8"));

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
