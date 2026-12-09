import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderMap, validateMap } from "./render.mjs";

const example = JSON.parse(readFileSync(new URL("../examples/shipment-map.json", import.meta.url), "utf8"));
const template = readFileSync(new URL("../assets/map.html", import.meta.url), "utf8");

test("the example renders reproducibly as a single page", () => {
  const page = renderMap(example, template);
  assert.equal(page, renderMap(example, template));
  const [, encoded] = page.match(/id="flow-data">([^<]*)<\/script>/);
  assert.deepEqual(JSON.parse(encoded), example);
  assert.doesNotMatch(page, /<(?:script|link)\b[^>]*(?:src|href)=/);
});

test("markup characters round-trip as plain data", () => {
  const map = structuredClone(example);
  map.title = "</script><p>example & detail</p>";
  const page = renderMap(map, template);
  assert.doesNotMatch(page, /<p>example/);
  const [, encoded] = page.match(/id="flow-data">([^<]*)<\/script>/);
  assert.equal(JSON.parse(encoded).title, map.title);
});

test("branch and cross-flow destinations must exist", () => {
  const map = structuredClone(example);
  map.flows[0].steps[0].next[1] = "missing";
  assert.throws(() => validateMap(map), /next\[1\].*unknown step "missing"/);
  map.flows[0].steps[0].next[1] = "reject-request";
  map.flows[0].steps[1].related[0].step = "missing";
  assert.throws(() => validateMap(map), /related\[0\]\.step.*unknown step "missing"/);
});

test("evidence links use HTTP or HTTPS without credentials", () => {
  const map = structuredClone(example);
  const [source] = map.flows[0].steps[1].evidence;
  source.url = "file:///example";
  assert.throws(() => validateMap(map), /absolute HTTP or HTTPS URL/);
  source.url = "https://user@example.test/commit/example";
  assert.throws(() => validateMap(map), /without credentials/);
  source.url = "https://example.test/commit/example";
  assert.doesNotThrow(() => validateMap(map));
});

test("the map accepts a step with unknown view detail", () => {
  const map = structuredClone(example);
  map.flows[0].steps[0] = { id: "check-input", title: "Validate input" };
  assert.doesNotThrow(() => validateMap(map));
});
