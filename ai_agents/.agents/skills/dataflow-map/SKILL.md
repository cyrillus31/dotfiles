---
name: dataflow-map
description: Create an interactive, source-backed map of how data moves in a system, feature, or merge request. Follow a task from its trigger through calls, transformations, storage, and its outcome. Compare before and after, or teach one flow as a guided walkthrough.
---

# Dataflow map

Build a use-case graph plus its editable JSON input. The browser page works independently of a guided walkthrough. Use the top-down structure from walkthrough and the question-and-answer sequence from sequence-construction. A reader can deepen a step without losing the rest of the sequence.

1. **Start with the problem.** Write the page's main question in plain language for someone on their first day. Name the person or process, the action that starts the sequence, and the visible result in the answer. Give each use case, detail graph, node, and call its own question. Each question must explain why the next detail matters. Keep the same example IDs at each depth. Split independent tasks into separate use cases.
2. **Map calls in execution order.** Group endpoint nodes by the services that own them. Show the sender, direction, operation, and the actual shape of the relevant request and response on each arrow. Use real HTTP methods, paths, gRPC names, or event channels. A scheduler, queue, or browser can start a flow. Represent it by its actual role. Show replicas as separate context with deployment evidence.
3. **Open the operation in place.** Give an endpoint or service a detail graph for the handler that owns the next operation. Show consequential transforms, database writes and reads, queue producers and consumers, and published messages. Explain each rule in a few words. At the code level, show one transformation per node with a short excerpt, its reason, and its source address.
4. **Verify each snapshot independently.** For existing systems map only the current snapshot. For merge requests use the actual base and head commits and preserve the same IDs where the same operations exist. Add separate nodes and edges for real additions or removals. Include consequential errors and branches at the point where the outcomes diverge. Mark unverified details at the affected operation.
5. **Write the walkthrough.** Put short questions and answers in execution order, from trigger to response or final action. Link each step to its node. Start with the main questions. Let the reader trace one question or choose Walk every step for the full sequence. A full walkthrough follows each network question into its Data and handlers and Code sequences where needed. Make each detail answer the question of the operation that opens it. Carry one example with stable IDs across those levels. Put plain definitions, exact data, source links, and a failure example where they are needed. At a consequential fork, let the reader predict what happens or reveal the answer. Give the reader one takeaway at the end. See [walkthrough guidance](references/teaching.md).
6. **Keep a large map navigable.** Use one overview and named user tasks. Keep a task's first graph to the nodes needed to explain its outcome. A step's inspector shows that step's node. The free map lets the reader select other nodes and calls. Reuse path IDs on related nodes at each depth so Focus selection follows the same path. Verify that the reader can move nodes, dim unrelated items, hide parts explicitly, and use Back to recover the previous selection.

Read [the graph format](references/graph-format.md) and use [the shipment graph](examples/shipment-graph.json) as a small comparison example. See [tooling and sources](references/tooling.md) for layout and protocol conventions.

Use OpenAPI for HTTP entry points, Protobuf for RPC schemas, and AsyncAPI for messages when the project provides specifications. Confirm routes, mounts, clients, workers, and storage in source. For a local OpenAPI or Swagger JSON file, `node <skill>/scripts/openapi-inventory.mjs <spec.json>` lists declared HTTP operations. It does not resolve references or infer calls. For Python, read the relevant FastAPI or Flask registrations. For Go, check router mounts, generated registration, and the server implementation. If the project supplies traces, distinguish observed calls from source-only paths.

Start the local map with Docker Compose. Use an absolute path to the folder that contains `map.json`.

```sh
MAP_DIR=/absolute/path/to/map-folder docker compose -f <skill>/docker-compose.yaml up -d --wait
```

Open `http://127.0.0.1:8767/`. Set `MAP_PORT` and pass a different Compose project name with `-p` to run a second map. Both the skill and the map files mount read-only. When the UI shows **Map source changed**, select **Apply map update** to load the edits. For a direct local run, use `node <skill>/scripts/serve.mjs ./map-folder`. For an offline copy, use `node <skill>/scripts/render.mjs ./map-folder index.html`.

Use one JSON file per case and graph in new maps. The offline renderer also accepts [legacy version 1 maps](references/map-format.md). The HTML, theme, graph controls, and walkthrough are shared renderer assets. Check the use-case start, an arrow's request and response, a nested graph, and a complete walkthrough. For reviews, check Before and After walkthroughs, then check Diff for added or removed calls, HTTP method changes, and verified data fields, tables, and columns. Give matching operations stable IDs. Keep private diagrams local unless the user authorizes a specific publication destination.

## Optional adaptive lesson

Use the installed walkthrough skill's browser mode when the harness supplies a trusted, read-only model command. The map's existing walkthroughs also work with no model command. See [adaptive lessons](references/adaptive-lesson.md) for the launcher and command format.
