import { readFile } from "node:fs/promises";

const methods = ["get", "head", "post", "put", "patch", "delete", "options", "trace"];

function inventory(spec) {
  if (!spec || (spec.swagger !== "2.0" && !/^3\./.test(spec.openapi ?? ""))) {
    throw new Error("expected a Swagger 2.0 or OpenAPI 3.x JSON document");
  }
  const paths = spec.paths ?? {};
  if (typeof paths !== "object" || Array.isArray(paths)) {
    throw new Error("paths must be an object");
  }

  const operations = [];
  const unresolvedPathItems = [];
  for (const path of Object.keys(paths).sort()) {
    if (!path.startsWith("/")) continue;
    const item = paths[path];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`expected a path item object at ${path}`);
    }
    if (typeof item.$ref === "string") {
      unresolvedPathItems.push({ path, ref: item.$ref });
    }
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
        throw new Error(`expected an operation object for ${method.toUpperCase()} ${path}`);
      }
      const entry = { method: method.toUpperCase(), path };
      for (const key of ["operationId", "summary"]) {
        if (typeof operation[key] === "string") entry[key] = operation[key];
      }
      operations.push(entry);
    }
  }
  return { operations, unresolvedPathItems };
}

try {
  if (process.argv.length !== 3) throw new Error("Usage: node openapi-inventory.mjs <spec.json>");
  const spec = JSON.parse(await readFile(process.argv[2], "utf8"));
  process.stdout.write(`${JSON.stringify(inventory(spec), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`openapi-inventory: ${error.message}\n`);
  process.exitCode = 1;
}
