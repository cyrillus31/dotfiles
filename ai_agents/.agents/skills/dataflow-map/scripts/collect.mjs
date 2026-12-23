import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
}

function key(parts) {
  return "ref-" + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

export function candidates(result, file, symbol, revision, tool = "Codebase Memory") {
  if (result.has_more || result.truncated) throw Error("Incomplete result. Select one function.");
  const nodes = new Map();
  const edges = new Map();
  function add(name, path, line) {
    const id = key([path, name, Number(line)]);
    nodes.set(id, { id, label: name, kind: "transform", evidence: [{ label: path + ":" + line }] });
    return id;
  }
  for (const [name, line, kind, target, path, start, method] of result.rows) {
    if (symbol && name !== symbol) continue;
    const http = kind === "HTTP_CALLS";
    if (!http && (!path || path.startsWith("<") || !Number(start))) continue;
    const from = add(name, file, line);
    const to = http ? key(["http", method, target]) : add(target, path, start);
    if (http) nodes.set(to, { id: to, kind: "endpoint", label: [method, target].filter(Boolean).join(" ") });
    const id = key([from, to, kind]);
    edges.set(id, { id, from, to, label: http ? "Possible HTTP call" : "Possible call" });
  }
  if (!edges.size) throw Error("No candidate calls found. Check the symbol and inspect the source directly.");
  const ordered = items => [...items.values()].sort((a, b) => a.id.localeCompare(b.id));
  return {
    kind: "candidates", problem: "Which calls could " + (symbol || file) + " make?",
    description: tool + " · " + file + " · " + revision.slice(0, 12) +
      ". Verify each link in the source. Arrows show possible calls in no particular order.",
    nodes: ordered(nodes), edges: ordered(edges),
  };
}

export function fromKnowledgeGraph(input, file, symbol) {
  const nodes = new Map(input.nodes.map(node => [node.id, node]));
  const rows = [];
  for (const edge of input.edges) {
    if (edge.type !== "calls" || edge.direction !== "forward") continue;
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (source?.filePath !== file || !source.lineRange?.[0] || !target?.lineRange?.[0]) continue;
    rows.push([source.name, source.lineRange[0], "CALLS", target.name, target.filePath, target.lineRange[0]]);
  }
  return candidates({ rows }, file, symbol, input.project?.gitCommitHash || "unknown revision", "Understand Anything");
}

async function discover(repo, path, symbol) {
  const root = await realpath(repo);
  const file = relative(root, await realpath(resolve(root, path)));
  if (!/^[\w./@+-]+$/.test(file) || file.startsWith("../")) throw Error("Expected a file inside the repository");
  if (symbol && !/^[\w.$]+$/.test(symbol)) throw Error("Expected a function name");
  const git = (...args) => run("git", ["-C", root, ...args]);
  const revision = git("rev-parse", "HEAD");
  const clean = () => !git("status", "--porcelain", "--untracked-files=normal") && git("rev-parse", "HEAD") === revision;
  if (!clean()) throw Error("Use a clean checkout so the source has a specific revision.");
  const cli = (tool, args) => JSON.parse(run("codebase-memory-mcp", ["cli", "--quiet", tool, JSON.stringify(args)]));
  const { project } = cli("index_repository", { repo_path: root, index_worktree: true, mode: "fast" });
  if (!project) throw Error("Codebase Memory did not return a project");
  const query = "MATCH (a)-[e:CALLS|HTTP_CALLS]->(b) WHERE a.file_path = '" + file + "'" +
    (symbol ? " AND a.name = '" + symbol + "'" : "") +
    " RETURN a.name,a.start_line,type(e),b.name,b.file_path,b.start_line,b.method";
  const result = cli("query_graph", { project, query, format: "json", max_rows: 5000 });
  if (!clean()) throw Error("The checkout changed during analysis. Repeat the scan.");
  return candidates(result, file, symbol, revision);
}

export function recordedTrace(input, traceID) {
  const traces = input.data ?? [input];
  const matches = traces.filter(t => !traceID || t.traceID === traceID);
  if (matches.length !== 1) throw Error("Select exactly one Jaeger trace by trace ID");
  const [trace] = matches;
  if (!trace.traceID || !trace.spans?.length) throw Error("Expected a Jaeger JSON export with spans");
  const spans = [...trace.spans].sort((a, b) => a.startTime - b.startTime || a.spanID.localeCompare(b.spanID));
  const ids = new Map(spans.map((span, i) => [span.spanID, "span-" + (i + 1)]));
  if (ids.size !== spans.length) throw Error("Duplicate span ID");
  const edges = [];
  let missing = 0;
  const nodes = spans.map((span, i) => {
    if (!span.spanID || span.traceID !== trace.traceID || !Number.isFinite(span.startTime)
        || !Number.isFinite(span.duration) || span.duration < 0) throw Error("Invalid span or mixed trace IDs");
    const service = trace.processes?.[span.processID]?.serviceName ?? span.process?.serviceName;
    const tags = new Map((span.tags ?? []).map(t => [t.key, t.value]));
    const method = tags.get("http.request.method") ?? tags.get("http.method");
    const route = tags.get("http.route");
    const operation = method && route ? method + " " + route : "Span " + (i + 1);
    const id = ids.get(span.spanID);
    for (const ref of span.references ?? []) {
      if (ref.refType !== "CHILD_OF") continue;
      if (ref.traceID !== trace.traceID || !ids.has(ref.spanID)) { missing++; continue; }
      if (ref.spanID === span.spanID) throw Error("A span cannot be its own parent");
      edges.push({ id: "link-" + (edges.length + 1), from: ids.get(ref.spanID), to: id, label: "Child span" });
    }
    return { id, kind: method && route ? "endpoint" : "transform",
      label: (service || "Unknown service") + "\n" + operation,
      description: "Started " + (span.startTime - spans[0].startTime) / 1000 + " ms after the first recorded span. Duration " + span.duration / 1000 + " ms." };
  });
  return { kind: "trace", problem: "What did Jaeger record in this request?",
    description: "Trace " + trace.traceID + ". Each node is a timed operation (span). Arrows connect recorded parents to their children. Parallel operations can overlap." +
      (missing ? " Missing parents for " + missing + " links." : ""), nodes, edges };
}

export function contractChanges(label, entries) {
  if (!Array.isArray(entries)) throw Error("Expected an oasdiff changelog in JSON format");
  return { label, changes: entries.map(({ id, text, operation, path, level }) => {
    if (!id || !text) throw Error("Invalid oasdiff change");
    return { rule: id, text, operation: [operation, path].filter(Boolean).join(" ") || "API",
      severity: ({ 1: "Info", 2: "Warning", 3: "Error" })[level] ?? "Unclassified" };
  }) };
}

async function collect([kind, ...args]) {
  if (kind === "source" && [2, 3].includes(args.length)) return discover(...args);
  if (kind === "knowledge" && [2, 3].includes(args.length)) {
    return fromKnowledgeGraph(JSON.parse(await readFile(args[0], "utf8")), args[1], args[2]);
  }
  if (kind === "trace" && [1, 2].includes(args.length)) {
    return recordedTrace(JSON.parse(await readFile(args[0], "utf8")), args[1]);
  }
  if (kind === "contracts" && args.length === 3) {
    const [label, before, after] = args;
    const files = await Promise.all([realpath(before), realpath(after)]);
    const data = run("oasdiff", ["changelog", ...files, "--format", "json", "--allow-external-refs=false"]);
    return contractChanges(label, JSON.parse(data));
  }
  throw Error("Use source REPO FILE [FUNCTION], knowledge GRAPH FILE [FUNCTION], trace EXPORT.json [TRACE_ID] or contracts LABEL BEFORE AFTER");
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(await collect(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
