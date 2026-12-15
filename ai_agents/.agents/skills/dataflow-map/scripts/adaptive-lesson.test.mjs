import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const adapter = fileURLToPath(new URL("./adaptive-lesson.mjs", import.meta.url));
const map = fileURLToPath(new URL("../examples/shipment-graph.json", import.meta.url));

function turn(check) {
  const mock = `
    const prompt = require("node:fs").readFileSync(0, "utf8");
    if (!prompt.includes("Source map for this lesson:") || !prompt.includes("ship-order")) process.exit(2);
    process.stdout.write(JSON.stringify({step: {checks: [${JSON.stringify(check)}]}, checkpoint: {}}));
  `;
  return spawnSync(process.execPath, [adapter, "--adapter", map, JSON.stringify([process.execPath, "-e", mock])],
    { input: "Assess the reader's answer.", encoding: "utf8" });
}

test("adaptive lessons pass map context to the model and require multiple-choice checks", () => {
  const check = { prompt: "Which component receives the request?", options: ["Checkout API", "Carrier API"] };
  const valid = turn(check);
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout).step.checks, [check]);
  const invalid = turn({ prompt: check.prompt });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /multiple choices/);
});
