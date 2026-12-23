# Graph design and source tools

| Source | Use in this skill |
| --- | --- |
| [C4 dynamic diagrams](https://c4model.com/diagrams/dynamic) | Start with a use case and number the interactions. Keep the same actors and outcome when adding detail. |
| [C4 deployment diagrams](https://c4model.com/diagrams/deployment) | Keep a service distinct from a deployed replica. Show replica counts only with deployment evidence. |
| [Structurizr models as code](https://docs.structurizr.com/as-code) | Keep editable map data separate from the generated page. |
| [Cytoscape.js](https://js.cytoscape.org/) | Render compound service nodes, directed calls, selectable edges, and zoom without a server. |
| [Jaeger features](https://www.jaegertracing.io/docs/2.23/features/) | Keep a readable sequence next to the graph. Treat sampled traces as evidence of an observed run when available. |
| [OpenAPI](https://spec.openapis.org/oas/latest.html) and [AsyncAPI](https://www.asyncapi.com/docs/reference/specification/v3.0.0) | Read the HTTP contracts or asynchronous operations and message definitions when the project provides them. Verify routing and ownership in implementation. |

[ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html) supports nested layout and cross-group routing. The viewer computes a shared layout for both snapshots, following [LikeC4 model comparisons](https://likec4.dev/dsl/diff/). For dense cases, try [optional ELK coordinates](imports.md) before changing the authored graph.

Cytoscape.js 3.35.1 comes from the npm package `cytoscape@3.35.1`. The downloaded tarball matched `sha512-Eq7vF+RzjDVmUrfm/FpgVHHhnHKEjHLhbLlvbLfsUnDYgQHZ3WoQzMUWPz5F5OCDSBmoobMmL5xGqvrPOmzcAg==`. The renderer embeds the upstream minified distribution and the distribution includes its MIT notice. The separate license is in `assets/vendor/CYTOSCAPE-LICENSE`.
