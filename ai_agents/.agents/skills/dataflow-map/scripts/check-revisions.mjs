import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify, parseArgs } from "node:util";
import { readMapInput } from "./graph-input.mjs";
import { validateGraphMap } from "./graph-format.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "map-url": { type: "string", default: "http://127.0.0.1:8767/" }, hostname: { type: "string" } },
});
const [input] = positionals;
const { origin, protocol, hostname } = new URL(values["map-url"]);
const host = values.hostname;
const port = Number(process.env.MAP_CHECK_PORT ?? 8768);
if (!input || !host || !/^[a-z0-9][a-z0-9.-]*$/i.test(host) ||
    protocol !== "http:" || !["localhost", "127.0.0.1"].includes(hostname)) {
  throw new Error("Use check-revisions.mjs <map> --hostname <GitLab host> --map-url <local map URL>");
}
const map = await readMapInput(input);
validateGraphMap(map);
const run = promisify(execFile);
const env = { ...process.env, NO_PROXY: host, no_proxy: host };
for (const name of ["http_proxy", "https_proxy", "all_proxy"]) {
  delete env[name];
  delete env[name.toUpperCase()];
}

async function check({ url }) {
  if (!url) return { url };
  const mr = new URL(url);
  const match = /^\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/(\d+)\/?$/.exec(mr.pathname);
  if (mr.origin !== "https://" + host || !match) return { url };
  const endpoint = "projects/" + encodeURIComponent(match[1]) + "/merge_requests/" + match[2];
  try {
    const { stdout } = await run("glab", ["api", "--hostname", host, endpoint], { timeout: 12000, env });
    const { sha, diff_refs } = JSON.parse(stdout);
    return { url, head: sha, base: diff_refs?.base_sha };
  } catch {
    return { url };
  }
}

let pending;
createServer(async (request, response) => {
  if (request.headers.origin !== origin || request.headers.host !== "127.0.0.1:" + port ||
      request.method !== "GET" || request.url !== "/revisions") {
    response.writeHead(403).end();
    return;
  }
  pending ??= Promise.all((map.revisions ?? []).map(check)).finally(() => { pending = undefined; });
  const revisions = await pending;
  response.writeHead(200, {
    "access-control-allow-origin": origin, "content-type": "application/json", "cache-control": "no-store",
  });
  response.end(JSON.stringify(revisions));
}).listen(port, "127.0.0.1", () => console.log("Revision checks available for " + origin));
