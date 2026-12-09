# Map format, version 1

The renderer reads one JSON file and writes one HTML file. The HTML contains its styles and script. It needs no server, application credentials, or remote resources. Identical input and the same renderer version produce identical HTML. The map controls entry-point order, execution order and branches, text, evidence links, and change highlights.

| Field | Required contents |
| --- | --- |
| `version` | Integer `1`. |
| `title`, `description` | Page title and optional scope or outcome. |
| `revisions` | Optional list of `{ "label": "name", "base": "commit", "head": "commit" }` records. Use resolved commit IDs when possible. |
| `flows` | One or more flow objects. |
| Flow | `id`, `title`, `summary`, `entry`, and a nonempty `steps` array. |
| Entry | `kind`, `label`, and `client`. Kinds are `http`, `rpc`, `schedule`, `event`, `cli`, and `other`. A scheduler or queue can be the client. |
| Step | `id` and `title`. All fields in the next table are optional. |

IDs use lowercase ASCII letters, digits, and hyphens, starting with a letter or digit. Flow IDs are unique in the map. Step IDs are unique in their flow. Values are plain nonempty strings, except arrays, objects, and `version`. Keep map text short. Put longer specifics in `details`.

| Step field | Shape and use |
| --- | --- |
| `network` | `from`, `operation`, `to`, optional `details`. Name the component and protocol, or identify an in-process operation. |
| `data` | `input`, `output`, optional `details`. Show relevant wire fields, durable fields, or returned values. |
| `code` | `location`, `action`, optional `details`. Use the repository, file, symbol or line where known. |
| `business` | `rule` and optional `details`. Include it when a business condition explains a result. The view appears only in flows that have at least one such step. |
| `change` | `kind` is `added`, `changed`, or `removed`. Add `after` for an addition, both `before` and `after` for a change, or `before` for a removal. Cite both revisions as applicable. If a review omits a step's change object, the filter hides that step. |
| `evidence` | Array of `{ "label": "repo/path:line", "url": "https://…" }` objects. The URL is optional. Use repo labels for local sources and revision-pinned HTTP links when available. |
| `next` | Array of successor step IDs in the current flow. Omit it for a single edge to the next step in the array. Use an empty array for a terminal step that appears before other steps. List all actual destinations at a branch. A jump from a filtered view reveals unchanged steps when needed. |
| `related` | Array of `{ "flow": "flow-id", "step": "step-id", "label": "Open the consumer" }` objects. These links connect verified handoffs across entry points. They do not imply automatic execution. The link keeps the current view when the destination supports it. |

Use an explicit `next` edge to show a loop or branch. The list shows all mapped steps and the edge buttons let readers follow a branch. The URL fragment stores flow, step, view, and the review filter, so readers can reopen the same view. An illustrative field value should say that it is an example. An unknown field should say what evidence is missing.

On review updates, change the existing map where the source changed. Preserve unaffected IDs, order, and labels. Use `change.before` and `change.after` to state exactly what differs. If the change alters topology, keep the removed steps labelled and explain the difference. The renderer displays one evidence map with a change overlay. Use separate labelled flows when readers need to traverse two materially different execution paths.
