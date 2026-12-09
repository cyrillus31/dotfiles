---
name: service-dataflow-map
description: Create an interactive, source-backed system map or merge request comparison. Start from a user task, follow network calls between grouped service endpoints, then open handlers, storage, and code at the same point in the sequence. Use when someone asks for a visual system walkthrough, architecture map, data flow, or before-and-after review.
---

# Service data-flow map

Build a use-case graph plus its editable JSON input. The browser page works independently of a guided walkthrough. Use the top-down structure from walkthrough and the question-and-answer sequence from sequence-construction. A reader can deepen a step without losing the rest of the sequence.

1. **Start with the outcome.** Name the person or process, the action that starts the sequence, and the visible result. Write a short numbered sequence as questions and immediate answers. Keep the same example IDs at each depth. Split independent tasks into separate use cases.
2. **Map calls in execution order.** Group endpoint nodes by the services that own them. Show the sender, direction, operation, and the actual shape of the relevant request and response on each arrow. Use real HTTP methods, paths, gRPC names, or event channels. A scheduler, queue, or browser can start a flow. Represent it by its actual role. Show replicas as separate context with deployment evidence.
3. **Open the operation in place.** Give an endpoint or service a detail graph for the handler that owns the next operation. Show consequential transforms, database writes and reads, queue producers and consumers, and published messages. Explain each rule in a few words. At the code level, show one transformation per node with a short excerpt, its reason, and its source address.
4. **Verify each snapshot independently.** For existing systems map only the current snapshot. For merge requests use the actual base and head commits and preserve the same IDs where the same operations exist. Add separate nodes and edges for real additions or removals. Include consequential errors and branches at the point where the outcomes diverge. Mark unverified details at the affected operation.
5. **Keep a large map navigable.** Use one overview and named user tasks. Keep a task's first graph to the nodes needed to explain its outcome. Link details through the owning nodes. Verify that the reader can focus on a handler or hide unrelated parts without implying that the hidden calls were removed from the system.

Read [the graph format](references/graph-format.md) and use [the shipment graph](examples/shipment-graph.json) as a small comparison example. See [tooling and sources](references/tooling.md) for layout and protocol conventions.

Use OpenAPI for HTTP entry points, Protobuf for RPC schemas, and AsyncAPI for messages when the project provides specifications. Confirm routes, mounts, clients, workers, and storage in source. For a local OpenAPI or Swagger JSON file, `node <skill>/scripts/openapi-inventory.mjs <spec.json>` lists declared HTTP operations. It does not resolve references or infer calls. For Python, read the relevant FastAPI or Flask registrations. For Go, check router mounts, generated registration, and the server implementation. If the project supplies traces, distinguish observed calls from source-only paths.

Render with Node.js 22 or later:

```sh
node <skill>/scripts/render.mjs map.json index.html
```

The renderer accepts [legacy version 1 maps](references/map-format.md). For new maps use version 2. Open the result and check the use-case start, an edge's wire contract, a nested graph, focus and visibility controls, and the return to the same step. For reviews, check Before, After, and Diff against the matching sources. Keep private diagrams local unless the user authorizes a specific publication destination.
