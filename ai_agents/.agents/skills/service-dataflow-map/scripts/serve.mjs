import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { readMapInput } from "./graph-input.mjs";
import { renderGraphMap, validateGraphMap } from "./graph-format.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { port: { type: "string", default: "8767" }, host: { type: "string", default: "127.0.0.1" } },
});
const [input] = positionals;
const port = Number(values.port);
if (positionals.length !== 1 || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Usage: node scripts/serve.mjs <map-folder-or-json> [--port 8767]");
  process.exit(1);
}

async function load() {
  const map = await readMapInput(input);
  validateGraphMap(map);
  const version = createHash("sha256").update(JSON.stringify(map)).digest("hex");
  return { map, version };
}

function send(response, status, type, body) {
  response.writeHead(status, {
    "content-type": type + "; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

const initial = await load();
let page = { version: initial.version, html: await renderGraphMap(initial.map, { liveVersion: initial.version }) };
const server = createServer(async (request, response) => {
  if (request.method !== "GET" || !["/", "/map-version"].includes(request.url)) {
    send(response, 404, "text/plain", "Not found");
    return;
  }
  const versionRequest = request.url === "/map-version";
  try {
    const { map, version } = await load();
    if (versionRequest) {
      send(response, 200, "application/json", JSON.stringify({ version }));
      return;
    }
    if (page.version !== version) page = { version, html: await renderGraphMap(map, { liveVersion: version }) };
    send(response, 200, "text/html", page.html);
  } catch (error) {
    if (versionRequest) send(response, 422, "application/json", JSON.stringify({ error: error.message }));
    else send(response, 422, "text/plain", "The map could not be loaded.\n" + error.message);
  }
});
server.listen(port, values.host, () => console.log("Service data-flow map on " + values.host + ":" + port));
