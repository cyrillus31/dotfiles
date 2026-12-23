# How do you check a map against code, API files and recorded requests?

Run the commands from a trusted local folder. Set `SKILL` to the directory
that contains this skill's `SKILL.md`. Set `MAP` to the map directory.
Use absolute paths. The server reads prepared JSON files. It never runs
the tools. Keep private exports and generated maps outside the skill.

## Which calls could the code make?

Use [Codebase Memory](https://github.com/DeusData/codebase-memory-mcp)
on a clean Git checkout. The tested command uses version 0.13.0 on PATH.
It builds a local code graph in fast mode and queries the outgoing calls
of one file or function. Omit the final function name to inspect a file.

```sh
node "$SKILL/scripts/collect.mjs" source "$REPO" orders.go ship > "$MAP/calls.json"
```

Already have an [Understand Anything](https://github.com/KnowifyLab/Understand-Anything)
export? Use this command instead. It keeps forward call edges with file
and line locations at both ends.

```sh
node "$SKILL/scripts/collect.mjs" knowledge \
  "$REPO/.ua/knowledge-graph.json" orders.go ship > "$MAP/calls.json"
```

Check the commit and each call site. A framework may supply a dependency
or add a route prefix elsewhere. An empty result cannot establish absence.
Confirm the client URL, router mount and handler before drawing a network call.
The tool reports definition lines. They can differ from the call sites.

## What happened in one request?

Use a local [Jaeger JSON export](https://www.jaegertracing.io/docs/latest/apis/)
with `data[].spans` and `processes`, or a single trace object. Supply the
trace ID if the file contains several traces. Confirm the deployment revision
before attaching a trace. Use only an export you can associate with the node.

```sh
node "$SKILL/scripts/collect.mjs" trace "$EXPORT" "$TRACE_ID" > "$MAP/request.json"
```

Each span records one timed operation. The graph uses explicit `CHILD_OF`
references. Start times can overlap. A missing parent leaves a gap.
The importer retains trace IDs, service names, HTTP methods, route templates
and timing. Review these for private values. It omits raw URLs, arbitrary
operation names, headers and bodies. Use separate verified examples for data.

## Where should a reader see these graphs?

Add the generated files to the matching snapshot's `graphs` in `map.json`.
Use unique graph IDs across snapshots. This example shows two entries.

```json
{
  "ship-candidates": "calls.json",
  "ship-request": "request.json"
}
```

Add `"insights": ["ship-candidates", "ship-request"]` to the existing
handler node in that snapshot. Include only the reports you generated.
Avoid changing its `detail` link. In Before or After, select the handler.
Open **Candidate calls** or **Recorded trace**. Select **Back** to return.
The walkthrough and the flow change counts use only the authored flow.

## Which API changes does the specification declare?

Use [oasdiff](https://github.com/oasdiff/oasdiff) on PATH (tested with
1.46.0). Supply two local, self-contained OpenAPI files in revision order.
The command disables external references. Bundle split files first.

```sh
node "$SKILL/scripts/collect.mjs" contracts Checkout "$BASE" "$HEAD" > "$MAP/checkout.json"
```

Add `"contracts": ["checkout.json"]` at the top of `map.json`. Open
**Diff → All use cases**. The API contract section shows the operation,
severity and change for each oasdiff rule. Check service-wide changes
separately from the calls in a use case. Rebuild the report when either
specification changes.

## How can you compare a dense graph without moving shared nodes?

The viewer lays out the union of both snapshots by default. For a dense
map, compare the default with an optional [ELK](https://github.com/kieler/elkjs)
layout. Run the following in an empty tools directory. The install stays
in that directory. The browser only needs the resulting coordinates.

```sh
npm install --no-save --ignore-scripts elkjs@0.12.2
node "$SKILL/scripts/elk-layout.mjs" "$MAP" > "$MAP/layout.next.json" &&
  mv "$MAP/layout.next.json" "$MAP/layout.json"
```

Add `"layout": "layout.json"` at the top of `map.json`. Inspect the same
endpoint in Before, After and Diff. Check arrowheads, text and service
boundaries. Remove the layout reference to restore the default. If a new
node lacks coordinates, the viewer uses the default for that graph.
Regenerate the file after editing connections or service groups.
