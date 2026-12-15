# Interactive graph format

## What files describe a map?

Use a `map.json` manifest with `version: 2`, a `title`, a `problem` question, and an optional `description` that answers it. Put use cases in `scenarios`. Set `graphs` to a map from graph IDs to graph data. Each scenario or graph can be a JSON object or a relative path to a JSON file in the manifest folder. For a review, put the previous `{scenarios, graphs}` under `base`. Use `revisions` to display exact comparisons as a list of `{label, base, head}`. For merge requests, also supply `url` and `author` on each revision. Put any relevant linked ticket context in the introduction.

```text
map-folder/
  map.json
  after/cases/ship-order.json
  after/graphs/shipment.json
  before/cases/ship-order.json
  before/graphs/shipment.json
```

In this example, set `scenarios` to `["after/cases/ship-order.json"]` and `graphs` to `{"shipment":"after/graphs/shipment.json"}`. Use the corresponding `before/` files under `base`. Edit a case to change its teaching sequence. Edit a graph to add or remove nodes and edges. The local server offers **Apply map update** for valid source edits.

## What does each object describe?

| Object | Fields |
| --- | --- |
| Scenario | `id`, `title`, `goal`, `graph`, and `sequence`. `problem` states the user task as a question. |
| Sequence item | `question` and `answer`. Optional `node` highlights a node in the current graph. Optional `path` selects one path ID at a shared node. Set `drill: false` when a later step teaches the same detail. Optional `check` has a `question`, a list of `choices`, and an `answer` that exactly matches one choice. |
| Graph | `nodes` and directed `edges`. A detail graph can have a `problem` question, `description`, and its own `sequence`. |
| Node | `id`, `label`, and `kind`. Optional `problem` is the question answered by the inspector. `parent` groups nodes. `detail` opens another graph. `paths` lists the path IDs that include this node. |
| Node evidence | Optional `description`, `evidence` entries with `label` and optional HTTP(S) `url`, `schema` with `format` and `text`, and `code` with `language`, `source`, and `why`. |
| Edge | `id`, `from`, `to`, and `label`. Optional `problem` asks what the call does. Add `evidence` in the same format as a node to identify the caller and receiver. Optional `step` gives the number of its question in the use-case sequence. Optional `request` and `response` each have `format` and `text`. Use the same fields for async messages and database transfers. |

The walkthrough starts with the use case's `sequence`. It follows each root question through its selected detail path before continuing. At each detail step, the recap names the owning node and the question that led to it. Use a stable path ID such as `save-shipment` on the endpoint, its handler, the write operation, and the result on that path. In a shared detail graph, tag the nodes on each path. This limits the walkthrough to that path and dims unrelated nodes. Use `drill: false` on a step that introduces work explained in detail at a later step.

## What can a reader inspect at one walkthrough step?

Set a scenario's optional `example` to one running example as a short sentence. State whether the values are illustrative. Set optional `takeaway` to the one fact the reader should remember at the end.

Add teaching detail where it answers the current question.

- `terms` maps exact names to short definitions.
- `example` is an ordered list of states with `address`, `format`, `text`, and optional `evidence`. Name the service, API method and path, database table, or file that owns each state in `address`. Use the same example ID in the request, intermediate states, and result.
- `failure` contains `attempt` and `outcome`. Use the same inputs as the successful path and name the first operation that fails.
- `check.explanation` can explain why the predicted outcome occurs. The card holds the answer until the reader chooses a prediction or **Show answer**.

In Before and After, the step disclosure shows both answers when the same node and detail path identify a changed step. Keep shared paths stable across revisions. A reader can still use Diff to inspect additions or removals.

Node kinds are `service`, `client`, `endpoint`, `worker`, `database`, `queue`, `topic`, `handler`, `transform`, `replica`, and `external`. An HTTP endpoint is one operation such as `POST /shipments`. Use distinct nodes for timers, workers, topics, and databases. A node of kind `service` groups the operations it owns.

Use lowercase IDs with digits and hyphens. Node and edge IDs share a namespace within a graph and its comparison. Keep stable IDs for a scenario, its root graph, a node that stays in the same group, and a call between the same two nodes. Give a moved node or rewired call a new ID. Diff then shows both paths. Order edge entries in execution order. Separate branches have separate arrows. Keep endpoint and row examples at the same value across connected graphs.

Use `request` and `response` to show the JSON or Protobuf fields that cross a boundary. Use `schema` on a database, queue, or topic node to show the stored or transferred record and its relevant fields. State whether values are illustrative. Give each code node one transformation with a short verified excerpt and a reason. Evidence URLs must exclude credentials.

## What changed between revisions?

Set `coverage` on the map to describe the flows traced and any omitted scope. If a use case appears on just one side, the other side displays **Not mapped** and Diff excludes that case. To confirm absence, add a list of sources under that use-case ID in the other snapshot. For example, this fictional base revision establishes which shipment operations existed.

```json
{
  "absentScenarios": {
    "track-shipment": [{"label": "checkout/routes.go:42", "url": "https://git.example.org/team/checkout/-/blob/abc1234/routes.go#L42"}]
  }
}
```

Diff lists changes in the selected graph and the graphs it opens. Use the same endpoint ID for the same operation if the HTTP method changes. Use a new edge ID when the sender or receiver changes. To record confirmed deprecation, set `deprecated: true` on the existing node or edge.

Add `fields` to `request`, `response`, or `schema` to name verified contract fields. The keys are field names such as `body.enabled`. The values describe the type or rule as text. Supply the field inventory on both revisions. Diff groups sample text changes under **Example values changed**.

Use snapshot-level `tables` with the same review scope in both revisions. A table key such as `checkout.shipment_jobs` names the database schema and table. Its value contains `columns`, which maps column names to definitions, and optional `evidence` links. An existing table with no columns in scope has an empty `columns` map. A table absent from a complete inventory for the review scope has no entry. Add or remove the table only when source confirms the change. You can put each inventory in its own JSON file and reference it as `"tables": "after/tables.json"`. The table inventory describes the whole review. Graph nodes describe the stores in each flow.

Each Diff row uses the sources attached to the item in Before and After. Pin each source URL to the corresponding commit and line. A table may specify `columnEvidence`, a map from a column name to a list of sources. Diff uses that column’s sources when present and the table’s sources otherwise.

## How can I check the saved commits?

Start the helper alongside the map on the host with an authenticated `glab` command. Set the GitLab hostname explicitly and use the exact origin of the map. The following command uses an illustrative hostname.

```sh
node <skill>/scripts/check-revisions.mjs /path/to/map-folder --hostname git.example.org --map-url http://127.0.0.1:8767/
```

Keep the helper running. Select **Check MR revisions** on the live page. The helper reads the listed MR URLs at startup and queries GitLab when you click. It checks the MR commit and comparison base. Restart it when the list of MRs changes. For a second helper, set the same unused `MAP_CHECK_PORT` on its map server and helper. The default is 8768.

The same input and bundled renderer produce the same HTML. The page runs offline. It contains the bundled [Cytoscape.js](https://js.cytoscape.org/) 3.35.1 distribution under its MIT license. Its upstream package checksum is recorded in [tooling.md](tooling.md).
