# Interactive graph format

Supply one JSON map with `version: 2`, a `title`, an optional `description`, and one or more use cases in `scenarios`. `graphs` maps graph IDs to graph data. For review mode, put the previous `{scenarios, graphs}` under `base`. The top-level entries describe the current revision. Use `revisions` to display exact comparisons as a list of `{label, base, head}`.

| Object | Fields |
| --- | --- |
| Scenario | `id`, `title`, `goal`, `graph`, and `sequence` |
| Sequence item | `question` and `answer`. Optional `node` highlights a node in the scenario graph. |
| Graph | `nodes` and directed `edges` |
| Node | `id`, `label`, and `kind`. Optional `parent` groups the node inside another node in the same graph. Optional `detail` opens another graph. |
| Node evidence | Optional `description`, `evidence` entries with `label` and optional HTTP(S) `url`, `schema` with `format` and `text`, and `code` with `language`, `source`, and `why`. |
| Edge | `id`, `from`, `to`, and `label`. Optional `step` gives the number of its question in the use-case sequence. Set it when a node receives calls from several steps. Optional `request` and `response` each have `format` and `text`. Use the same fields for async message or database transfer evidence and state which interaction it is. |

Node kinds are `service`, `client`, `endpoint`, `worker`, `database`, `queue`, `topic`, `handler`, `transform`, `replica`, and `external`. An HTTP endpoint is one operation such as `POST /shipments`. Use distinct nodes for timers, workers, topics, and databases. A node of kind `service` groups the operations it owns.

Use lowercase IDs with digits and hyphens. Node and edge IDs share a namespace within a graph and its comparison. Keep stable IDs for a scenario, its root graph, a node that stays in the same group, and a call between the same two nodes. Give a moved node or rewired call a new ID. Diff then shows both paths. Order edge entries in execution order. Separate branches have separate arrows. Keep endpoint and row examples at the same value across connected graphs.

Use `request` and `response` to show the JSON or Protobuf fields that cross a boundary. Use `schema` on a database, queue, or topic node to show the stored or transferred record and its relevant fields. State whether values are illustrative. Give each code node one transformation with a short verified excerpt and a reason. Evidence URLs must exclude credentials.

The same input and bundled renderer produce the same HTML. The page runs offline. It contains the bundled [Cytoscape.js](https://js.cytoscape.org/) 3.35.1 distribution under its MIT license. Its upstream package checksum is recorded in [tooling.md](tooling.md).
