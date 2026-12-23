import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

export function mapVersion(map) {
  return createHash("sha256").update(JSON.stringify(map)).digest("hex");
}

export async function readMapInput(input) {
  const manifest = (await stat(input)).isDirectory() ? join(input, "map.json") : input;
  const root = await realpath(dirname(manifest));
  const map = JSON.parse(await readFile(manifest, "utf8"));
  if (map?.version !== 2) return map;

  async function expand(value) {
    if (typeof value !== "string") return value;
    if (isAbsolute(value) || extname(value) !== ".json") throw new Error(`Expected a relative JSON reference: ${value}`);
    const path = await realpath(resolve(root, value));
    const within = relative(root, path);
    if (within === ".." || within.startsWith("../") || within.startsWith("..\\") || isAbsolute(within)) {
      throw new Error(`JSON reference escapes the map folder: ${value}`);
    }
    return JSON.parse(await readFile(path, "utf8"));
  }

  async function snapshot(value) {
    if (!value?.graphs || !Array.isArray(value.scenarios)) return value;
    const scenarios = await Promise.all(value.scenarios.map(expand));
    const entries = await Promise.all(Object.entries(value.graphs).map(async ([id, graph]) => [id, await expand(graph)]));
    const tables = await expand(value.tables);
    return { ...value, scenarios, graphs: Object.fromEntries(entries), ...(tables === undefined ? {} : { tables }) };
  }

  const result = await snapshot(map);
  if (Array.isArray(map.contracts)) result.contracts = await Promise.all(map.contracts.map(expand));
  if (map.layout !== undefined) result.layout = await expand(map.layout);
  if (map.base !== undefined) result.base = await snapshot(map.base);
  return result;
}
