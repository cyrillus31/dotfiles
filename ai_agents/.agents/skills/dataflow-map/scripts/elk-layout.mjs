import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readMapInput } from "./graph-input.mjs";
import { validateGraphMap } from "./graph-format.mjs";
import { layoutGraph } from "../assets/graph/layout.js";

if (process.argv.length !== 3) throw Error("Usage: node elk-layout.mjs MAP");
const map = await readMapInput(process.argv[2]);
validateGraphMap(map);
const ELK = createRequire(resolve("package.json"))("elkjs/lib/elk.bundled.js");
const elk = new ELK();
const layout = Object.create(null);
for (const id of new Set([...Object.keys(map.graphs), ...Object.keys(map.base?.graphs ?? {})])) {
  const graph = layoutGraph(map.base?.graphs[id], map.graphs[id]);
  const root = { id: "layout-root", children: [], layoutOptions: {
    "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.spacing.nodeNode": "65", "elk.layered.spacing.nodeNodeBetweenLayers": "150",
    "elk.padding": "[top=65,left=40,bottom=40,right=40]",
  } };
  const nodes = new Map(graph.nodes.map(node => [node.id, { id: "n:" + node.id, width: 210, height: 82 }]));
  for (const node of graph.nodes) {
    const parent = node.parent ? nodes.get(node.parent) : root;
    (parent.children ??= []).push(nodes.get(node.id));
    if (node.parent) parent.layoutOptions = root.layoutOptions;
  }
  root.edges = graph.edges.map(edge => ({ id: "e:" + edge.id, sources: ["n:" + edge.from], targets: ["n:" + edge.to] }));
  const positions = Object.create(null);
  function collect(group, x, y) {
    for (const node of group.children ?? []) {
      if (node.children) collect(node, x + node.x, y + node.y);
      else positions[node.id.slice(2)] = { x: x + node.x + node.width / 2, y: y + node.y + node.height / 2 };
    }
  }
  collect(await elk.layout(root), 0, 0);
  layout[id] = positions;
}
console.log(JSON.stringify(layout, null, 2));
