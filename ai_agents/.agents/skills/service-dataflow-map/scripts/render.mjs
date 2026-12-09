import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderGraphMap } from "./graph-format.mjs";
import { readMapInput } from "./graph-input.mjs";

const entryKinds = ["http", "schedule", "event", "cli", "rpc", "other"];
const viewFields = {
  network: ["from", "operation", "to"],
  data: ["input", "output"],
  code: ["location", "action"],
  business: ["rule"],
};
const identifier = /^[a-z0-9][a-z0-9-]*$/;

function requireValue(condition, path, message) {
  if (!condition) throw new Error(`${path} ${message}`);
}

function object(value, path, required, optional = []) {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value), path, "must be an object");
  for (const key of required) {
    requireValue(Object.hasOwn(value, key), `${path}.${key}`, "is required");
  }
  for (const key of Object.keys(value)) {
    requireValue(required.includes(key) || optional.includes(key), `${path}.${key}`, "is not a supported field");
  }
}

function string(value, path) {
  requireValue(typeof value === "string" && value.trim().length > 0, path, "must be a nonempty string");
}

function fields(value, path, required, optional = []) {
  object(value, path, required, optional);
  for (const key of Object.keys(value)) string(value[key], `${path}.${key}`);
}

function array(value, path, min = 0) {
  requireValue(Array.isArray(value) && value.length >= min, path, `must be an array with at least ${min} item(s)`);
}

function uniqueId(value, path, seen) {
  string(value, path);
  requireValue(identifier.test(value), path, "must use lowercase letters, numbers, and hyphens");
  requireValue(!seen.has(value), path, `duplicates "${value}"`);
  seen.add(value);
}

function validateStep(step, path, seen) {
  object(step, path, ["id", "title"], [...Object.keys(viewFields), "change", "evidence", "next", "related"]);
  uniqueId(step.id, `${path}.id`, seen);
  string(step.title, `${path}.title`);
  for (const [view, required] of Object.entries(viewFields)) {
    if (Object.hasOwn(step, view)) fields(step[view], `${path}.${view}`, required, ["details"]);
  }
  if (Object.hasOwn(step, "change")) {
    const field = `${path}.change`;
    fields(step.change, field, ["kind"], ["before", "after"]);
    const { kind, before, after } = step.change;
    requireValue(["added", "changed", "removed"].includes(kind), `${field}.kind`, "must be added, changed, or removed");
    requireValue(kind === "added" || before, `${field}.before`, "is required for changed and removed steps");
    requireValue(kind === "removed" || after, `${field}.after`, "is required for changed and added steps");
  }
  if (Object.hasOwn(step, "evidence")) {
    array(step.evidence, `${path}.evidence`);
    step.evidence.forEach((source, index) => {
      const field = `${path}.evidence[${index}]`;
      fields(source, field, ["label"], ["url"]);
      if (Object.hasOwn(source, "url")) {
        const url = URL.canParse(source.url) ? new URL(source.url) : null;
        requireValue(url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password,
          `${field}.url`, "must be an absolute HTTP or HTTPS URL without credentials");
      }
    });
  }
  if (Object.hasOwn(step, "next")) {
    array(step.next, `${path}.next`);
    const nextIds = new Set();
    step.next.forEach((id, index) => uniqueId(id, `${path}.next[${index}]`, nextIds));
  }
  if (Object.hasOwn(step, "related")) {
    array(step.related, `${path}.related`);
    step.related.forEach((link, index) => fields(link, `${path}.related[${index}]`, ["flow", "step", "label"]));
  }
}

function validateFlows(flows, root, minimum) {
  array(flows, root, minimum);
  const flowIds = new Set();
  const stepsByFlow = new Map();
  flows.forEach((flow, index) => {
    const path = `${root}[${index}]`;
    object(flow, path, ["id", "title", "summary", "entry", "steps"]);
    uniqueId(flow.id, `${path}.id`, flowIds);
    fields({ title: flow.title, summary: flow.summary }, path, ["title", "summary"]);
    fields(flow.entry, `${path}.entry`, ["kind", "label", "client"]);
    requireValue(entryKinds.includes(flow.entry.kind), `${path}.entry.kind`, `must be one of ${entryKinds.join(", ")}`);
    array(flow.steps, `${path}.steps`, 1);
    const stepIds = new Set();
    flow.steps.forEach((step, i) => validateStep(step, `${path}.steps[${i}]`, stepIds));
    stepsByFlow.set(flow.id, stepIds);
    flow.steps.forEach((step, i) => {
      step.next?.forEach((id, j) => requireValue(stepIds.has(id), `${path}.steps[${i}].next[${j}]`, `refers to unknown step "${id}"`));
    });
  });
  flows.forEach((flow, i) => {
    flow.steps.forEach((step, j) => {
      step.related?.forEach((link, k) => {
        const path = `${root}[${i}].steps[${j}].related[${k}]`;
        requireValue(stepsByFlow.has(link.flow), `${path}.flow`, `refers to unknown flow "${link.flow}"`);
        requireValue(stepsByFlow.get(link.flow).has(link.step), `${path}.step`, `refers to unknown step "${link.step}"`);
      });
    });
  });
}

export function validateMap(map) {
  object(map, "map", ["version", "title", "flows"], ["description", "revisions", "baseFlows"]);
  requireValue(map.version === 1, "map.version", "must be 1");
  string(map.title, "map.title");
  if (Object.hasOwn(map, "description")) string(map.description, "map.description");
  if (Object.hasOwn(map, "revisions")) {
    array(map.revisions, "map.revisions", 1);
    map.revisions.forEach((revision, index) => fields(revision, `map.revisions[${index}]`, ["label", "base", "head"]));
  }
  const comparison = Object.hasOwn(map, "baseFlows");
  validateFlows(map.flows, "map.flows", comparison ? 0 : 1);
  if (comparison) {
    validateFlows(map.baseFlows, "map.baseFlows", 0);
    requireValue(map.flows.length + map.baseFlows.length > 0, "map", "must have a flow in at least one snapshot");
  }
}

function comparableSteps(flow) {
  return flow.steps.map((step, index) => ({
    title: step.title,
    ...Object.fromEntries(Object.entries(viewFields).map(([view, keys]) => [
      view, step[view] && [...keys, "details"].map((key) => step[view][key]),
    ])),
    next: step.next ?? flow.steps.slice(index + 1, index + 2).map((next) => next.id),
    related: (step.related ?? []).map(({ flow, step, label }) => [flow, step, label]),
    entry: index === 0 ? [flow.title, flow.summary, flow.entry.kind, flow.entry.label, flow.entry.client] : undefined,
  }));
}

function markChanges(flows, otherFlows, before) {
  const peers = new Map(otherFlows.map((flow) => [flow.id, flow]));
  return flows.map((flow) => {
    const peer = peers.get(flow.id);
    const peerSteps = peer && new Map(comparableSteps(peer).map((step, i) => [peer.steps[i].id, step]));
    const steps = comparableSteps(flow);
    return {
      ...flow,
      steps: flow.steps.map(({ change, ...step }, index) => {
        const previous = peerSteps?.get(step.id);
        const kind = previous ? "changed" : before ? "removed" : "added";
        if (previous && JSON.stringify(previous) === JSON.stringify(steps[index])) return step;
        const note = change ?? peer?.steps.find((item) => item.id === step.id)?.change;
        return { ...step, change: note?.kind === kind ? note : { kind } };
      }),
    };
  });
}

export function renderMap(map, template) {
  validateMap(map);
  if (map.baseFlows) {
    map = { ...map, flows: markChanges(map.flows, map.baseFlows, false), baseFlows: markChanges(map.baseFlows, map.flows, true) };
  }
  // Escape HTML-significant characters before embedding JSON in a script element.
  const data = JSON.stringify(map).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  return template.replace("<!-- MAP_JSON -->", () => data);
}

async function main() {
  const [input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || resolve(input) === resolve(output)) {
    throw new Error("Usage: node render.mjs <map.json> <output.html> (distinct paths)");
  }
  const map = await readMapInput(input);
  const page = map?.version === 2
    ? await renderGraphMap(map)
    : renderMap(map, await readFile(new URL("../assets/map.html", import.meta.url), "utf8"));
  await writeFile(output, page, "utf8");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`service-dataflow-map: ${error.message}\n`);
    process.exitCode = 1;
  });
}
