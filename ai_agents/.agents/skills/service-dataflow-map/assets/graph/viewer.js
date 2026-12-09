(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const map = JSON.parse($("graph-data").textContent);
  const initial = new URLSearchParams(location.hash.slice(1));
  const modes = map.base ? ["before", "after", "diff"] : ["after"];
  const kindNames = {
    service: "Service", client: "Client", endpoint: "Endpoint", worker: "Worker",
    database: "Data store", queue: "Queue", topic: "Topic", handler: "Handler",
    transform: "Transformation", replica: "Replica", external: "External system",
  };
  const scenarioList = [...map.scenarios, ...(map.base?.scenarios ?? [])
    .filter((item) => !map.scenarios.some((current) => current.id === item.id))];
  let mode = modes.includes(initial.get("view")) ? initial.get("view") : "after";
  let scenarioId = scenarioList.some((item) => item.id === initial.get("case"))
    ? initial.get("case") : (map.scenarios[0] ?? scenarioList[0])?.id;
  let trail = (initial.get("path") ?? "").split("/").filter(Boolean);
  let selection = initial.get("select") || null;
  let sequenceIndex = initial.has("step") ? Number(initial.get("step")) : null;
  let focus = false;
  let focusPaths = [];
  let tour;
  const drillHistory = [];
  const draggedByGraph = new Map();
  let visibleGraph;
  let graphId;
  let graphDepth = 0;
  let network;
  const hiddenByGraph = new Map();
  const buttons = new Map();

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(text, onClick) {
    const node = element("button", text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort()
        .filter((key) => !["evidence", "step", "problem", "paths"].includes(key))
        .map((key) => [key, stable(value[key])]));
    }
    return value;
  }

  function signature(item, graphs, seen = new Set()) {
    const detail = graphs[item.detail];
    if (!detail || seen.has(item.detail)) return stable(item);
    const path = new Set(seen).add(item.detail);
    return [stable(item), detail.nodes.map((child) => signature(child, graphs, path)), stable(detail.edges)];
  }

  function compareItems(oldItems, newItems) {
    const oldById = new Map(oldItems.map((item) => [item.id, item]));
    const newById = new Map(newItems.map((item) => [item.id, item]));
    return [...new Set([...newById.keys(), ...oldById.keys()])].map((id) => {
      const before = oldById.get(id);
      const after = newById.get(id);
      const state = !before ? "added" : !after ? "removed"
        : JSON.stringify(signature(before, map.base.graphs)) === JSON.stringify(signature(after, map.graphs))
          ? "same" : "changed";
      return { item: after ?? before, before, after, state };
    });
  }

  function graphFor(id) {
    const before = map.base?.graphs[id];
    const after = map.graphs[id];
    if (mode === "diff") {
      if (!before && !after) return null;
      return {
        nodes: compareItems(before?.nodes ?? [], after?.nodes ?? []),
        edges: compareItems(before?.edges ?? [], after?.edges ?? []),
      };
    }
    const graph = mode === "before" ? before : after;
    return graph && {
      nodes: graph.nodes.map((item) => ({ item })),
      edges: graph.edges.map((item) => ({ item })),
    };
  }

  function scenarioFor(id) {
    const current = mode === "before" ? map.base.scenarios : map.scenarios;
    return current.find((item) => item.id === id)
      ?? (mode === "diff" ? map.base.scenarios.find((item) => item.id === id) : undefined);
  }

  function resolvePath(scenario) {
    graphId = scenario?.graph;
    visibleGraph = graphId ? graphFor(graphId) : null;
    graphDepth = 0;
    const path = [{ label: "Network map", depth: 0 }];
    for (const nodeId of trail) {
      const record = visibleGraph?.nodes.find(({ item }) => item.id === nodeId);
      const detail = record?.item.detail ?? record?.before?.detail;
      const target = detail && graphFor(detail);
      if (!target) break;
      graphId = detail;
      visibleGraph = target;
      path.push({ label: record.item.label, depth: ++graphDepth });
    }
    return path;
  }

  function saveLocation() {
    const fragment = new URLSearchParams({ case: scenarioId ?? "", view: mode });
    if (trail.length) fragment.set("path", trail.join("/"));
    if (selection) fragment.set("select", selection);
    if (sequenceIndex !== null) fragment.set("step", sequenceIndex);
    history.replaceState(null, "", "#" + fragment.toString());
  }

  function openDetail(nodeId) {
    tour = undefined;
    drillHistory.push(viewState());
    if (!graphDepth) {
      const index = rootIndex(scenarioFor(scenarioId));
      sequenceIndex = index >= 0 ? index : null;
    }
    trail = [...trail.slice(0, graphDepth), nodeId];
    selection = null;
    render();
    $("selection").focus();
  }

  function openDepth(depth) {
    tour = undefined;
    selection = trail[depth] ? "n:" + trail[depth] : null;
    trail = trail.slice(0, depth);
    drillHistory.length = Math.min(drillHistory.length, depth);
    render();
  }

  function viewState() {
    return { trail, selection, sequenceIndex, focus, focusPaths };
  }

  function restoreView(view) {
    ({ trail, selection, sequenceIndex, focus, focusPaths } = view);
    render();
  }

  function pickScenario(id) {
    scenarioId = id;
    trail = [];
    selection = null;
    sequenceIndex = null;
    focus = false;
    focusPaths = [];
    tour = undefined;
    drillHistory.length = 0;
    render();
    $("scenarios").querySelector('[aria-current="true"]').focus();
  }

  function renderNavigation(scenario, path) {
    $("scenarios").replaceChildren();
    for (const item of scenarioList) {
      const current = scenarioFor(item.id);
      const control = button((current ?? item).title, () => pickScenario(item.id));
      control.setAttribute("aria-current", String(item.id === scenarioId));
      if (!current) control.append(element("small", "Absent in this revision"));
      $("scenarios").append(control);
    }
    $("scenario-title").textContent = (scenario ?? scenarioList.find((item) => item.id === scenarioId))?.title ?? "";
    $("goal").textContent = scenario?.goal || "";
    $("case-problem").textContent = scenario?.problem ?? scenario?.sequence[0]?.question ?? "";
    $("back").hidden = !graphDepth;
    const sequence = $("sequence");
    const list = sequence.querySelector("ol");
    sequence.hidden = !scenario?.sequence?.length;
    list.replaceChildren();
    for (const [index, item] of (scenario?.sequence ?? []).entries()) {
      const li = element("li");
      if (item.node) {
        const entry = button(item.question, () => {
          if (graphDepth) openDepth(0);
          choose("n:" + item.node, true, index);
        });
        entry.dataset.sequenceNode = item.node;
        entry.dataset.sequenceIndex = index;
        li.append(entry);
      } else {
        li.append(element("strong", item.question));
      }
      li.append(element("p", item.answer));
      list.append(li);
    }
    $("breadcrumbs").replaceChildren();
    for (const crumb of path) {
      if (crumb.depth > 0) $("breadcrumbs").append(element("span", "›"));
      $("breadcrumbs").append(crumb.depth === graphDepth ? element("strong", crumb.label)
        : button(crumb.label, () => openDepth(crumb.depth)));
    }
    for (const [key, control] of buttons) control.setAttribute("aria-pressed", String(mode === key));
  }

  const colors = { added: "#93e1b5", changed: "#ffd591", removed: "#ffabb9" };
  const styles = [
    { selector: "node", style: {
      "label": "data(display)", "color": "#f0f5fb", "font-size": 15, "font-weight": 600,
      "text-wrap": "wrap", "text-max-width": 172, "text-valign": "center", "text-halign": "center",
      "background-color": "#1a2938", "border-color": "#527287", "border-width": 1.4,
      "width": 193, "height": 67, "shape": "round-rectangle", "padding": 4,
    } },
    { selector: 'node[kind = "endpoint"], node[kind = "handler"]', style: {
      "background-color": "#173442", "border-color": "#659dad",
    } },
    { selector: 'node[kind = "database"], node[kind = "queue"], node[kind = "topic"]', style: {
      "background-color": "#223545", "border-color": "#89a4c1",
    } },
    { selector: "node:parent", style: {
      "padding": 25, "text-valign": "top", "text-halign": "center", "text-margin-y": -7,
      "background-color": "#142531", "border-color": "#4c7588", "border-width": 1.5,
    } },
    { selector: 'node[kind = "replica"]', style: {
      "opacity": .54, "border-style": "dashed", "height": 43,
    } },
    { selector: "edge", style: {
      "label": "data(display)", "width": 2.2, "curve-style": "bezier",
      "target-arrow-shape": "triangle", "target-arrow-color": "#d0f4ff", "line-color": "#8db2c2",
      "arrow-scale": 2.15, "color": "#c1daeb", "font-size": 12, "text-wrap": "wrap", "text-max-width": 108,
      "text-margin-y": -24,
      "text-background-color": "#101923", "text-background-opacity": .93, "text-background-padding": 3,
    } },
    ...Object.entries(colors).flatMap(([state, color]) => [
      { selector: "node." + state, style: { "border-color": color, "border-width": 2.7 } },
      { selector: "edge." + state, style: { "line-color": color, "target-arrow-color": color, "color": color, "width": 2.5 } },
    ]),
    { selector: ".same", style: { "opacity": .57 } },
    { selector: "edge.removed, node.removed", style: { "opacity": .62 } },
    { selector: "edge.removed", style: { "line-style": "dashed" } },
    { selector: "node.removed", style: { "border-style": "dashed" } },
    { selector: "node.selected", style: { "border-color": "#96e3f6", "border-width": 3, "opacity": 1 } },
    { selector: "edge.selected", style: { "line-color": "#96e3f6", "target-arrow-color": "#96e3f6", "width": 3, "opacity": 1 } },
    { selector: ".out-of-focus", style: { "opacity": .19 } },
    { selector: "node:parent.out-of-focus", style: { "opacity": .32 } },
    { selector: ".excluded", style: { "display": "none" } },
  ];

  function indexRecords(graph) {
    return new Map([...graph.nodes.map((entry) => ["n:" + entry.item.id, entry]),
      ...graph.edges.map((entry) => ["e:" + entry.item.id, entry])]);
  }

  function layoutPositions(graph, sequence) {
    const nodes = graph.nodes.map(({ item }) => item);
    const parentIds = new Set(nodes.map((node) => node.parent));
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const top = (item) => {
      while (item.parent) item = byId.get(item.parent);
      return item;
    };
    const lanes = new Map(nodes.filter((node) => !node.parent).map((node) => [node.id, []]));
    for (const node of nodes) {
      if (!parentIds.has(node.id)) lanes.get(top(node).id).push(node);
    }
    if ([...lanes.values()].some((lane) => lane.length > 1)) {
      const rows = Math.max(...[...lanes.values()].map((lane) => lane.length));
      return Object.fromEntries([...lanes.values()].flatMap((lane, column) =>
        lane.map((node, row) => ["n:" + node.id, {
          x: 335 * column, y: 103 * (row + (rows - lane.length) / 2),
        }])));
    }
    const order = new Map(sequence.map((item, index) => [item.node, index]));
    const rank = new Map(nodes.map((node) => [node.id, 0]));
    const incoming = new Map(nodes.map((node) => [node.id, 0]));
    const outgoing = new Map(nodes.map((node) => [node.id, []]));
    for (const { item: edge } of graph.edges) {
      if (edge.from === edge.to) continue;
      outgoing.get(edge.from).push(edge.to);
      incoming.set(edge.to, incoming.get(edge.to) + 1);
    }
    const ready = nodes.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
    const placed = new Set();
    for (let index = 0; index < ready.length; index += 1) {
      const nodeId = ready[index];
      placed.add(nodeId);
      for (const target of outgoing.get(nodeId)) {
        rank.set(target, Math.max(rank.get(target), rank.get(nodeId) + 1));
        incoming.set(target, incoming.get(target) - 1);
        if (incoming.get(target) === 0) ready.push(target);
      }
    }
    const cyclic = nodes.filter((node) => !placed.has(node.id));
    cyclic.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    cyclic.forEach((node, index) => rank.set(node.id, Math.max(rank.get(node.id), index)));
    const laneByGroup = new Map();
    const occupied = new Map();
    const positions = Object.create(null);
    for (const node of nodes) {
      if (parentIds.has(node.id)) continue;
      const lane = top(node);
      const group = lane.id === node.id && node.kind !== "service" ? "" : lane.id;
      if (!laneByGroup.has(group)) laneByGroup.set(group, laneByGroup.size);
      const column = rank.get(node.id);
      const key = group + ":" + column;
      const row = occupied.get(key) ?? 0;
      occupied.set(key, row + 1);
      positions["n:" + node.id] = { x: 325 * column, y: 140 * laneByGroup.get(group) + 80 * row };
    }
    return positions;
  }

  function displayLabel(node) {
    const endpoint = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/\S+)$/.exec(node.label);
    if (!endpoint) return node.label;
    const [, method, path] = endpoint;
    const lines = [];
    let line = "";
    for (const part of path.match(/\/[^/]*/g)) {
      if (line && line.length + part.length > 27) {
        lines.push(line);
        line = "";
      }
      line += part;
    }
    return [method, ...lines, line].join("\n");
  }

  function edgeDisplay(edge, order, state) {
    const number = edge.step ?? order.get(edge.to);
    const format = edge.request?.format || edge.response?.format;
    const firstLine = (number ? number + " · " : "") + edge.label;
    const tags = [format, state && state !== "same" ? state : null].filter(Boolean);
    return firstLine + (tags.length ? "\n" + tags.join(" · ") : "");
  }

  function renderCanvas(scenario) {
    network?.destroy();
    network = null;
    if (!visibleGraph) return;
    const sequence = graphDepth === 0 ? scenario.sequence : activeGraphs(scenario)[graphId]?.sequence ?? [];
    const order = new Map(sequence.filter((step) => step.node).map((step) => [step.node, sequence.indexOf(step) + 1]));
    const nodes = visibleGraph.nodes.map(({ item, state }) => ({
      group: "nodes",
      data: { id: "n:" + item.id, kind: item.kind, paths: item.paths ?? [],
        ...(item.parent ? { parent: "n:" + item.parent } : {}),
        display: displayLabel(item) + (state && state !== "same" ? "\n" + state : "") },
      classes: state ?? "",
    }));
    const edges = visibleGraph.edges.map(({ item, state }) => ({
      group: "edges", data: { id: "e:" + item.id, source: "n:" + item.from, target: "n:" + item.to,
        display: edgeDisplay(item, order, state) }, classes: state ?? "",
    }));
    const positions = layoutPositions(visibleGraph, sequence);
    const dragged = draggedByGraph.get(graphId) ?? new Map();
    draggedByGraph.set(graphId, dragged);
    for (const [id, position] of dragged) if (positions[id]) positions[id] = position;
    network = cytoscape({
      container: $("canvas"), elements: [...nodes, ...edges], style: styles,
      layout: { name: "preset", positions, fit: true, padding: 35 },
      minZoom: .15, maxZoom: 2.8, boxSelectionEnabled: false, autounselectify: true,
    });
    network.on("tap", "node, edge", (event) => choose(event.target.id()));
    network.on("dragfree", "node", ({ target }) => {
      target.union(target.descendants()).filter((node) => !node.isParent())
        .forEach((node) => dragged.set(node.id(), { ...node.position() }));
    });
  }

  function hiddenNodes() {
    if (!hiddenByGraph.has(graphId)) hiddenByGraph.set(graphId, new Set());
    return hiddenByGraph.get(graphId);
  }

  function updateGraphControls() {
    if (!network) return;
    const hidden = hiddenNodes();
    let near;
    const selected = selection && network.getElementById(selection);
    if (focus) {
      const pathNodes = network.nodes().filter((node) => node.data("paths").some((path) => focusPaths.includes(path)));
      if (pathNodes.length) {
        const nodes = selected?.length ? pathNodes.union(selected.isEdge() ? selected.connectedNodes() : selected) : pathNodes;
        const related = nodes.union(nodes.ancestors());
        near = related.union(network.edges().filter((edge) =>
          nodes.contains(edge.source()) && nodes.contains(edge.target())));
      } else if (selected?.length) {
        const endpoints = selected.isEdge() ? selected.connectedNodes() : selected.union(selected.descendants());
        near = endpoints.closedNeighborhood().union(selected);
        near = near.union(near.nodes().ancestors());
      }
    }
    network.batch(() => {
      for (const node of network.nodes()) {
        const reveal = tour && selected?.length && (selected.id() === node.id() || selected.ancestors().contains(node));
        const excluded = !reveal && (hidden.has(node.id()) || node.ancestors().some((item) => hidden.has(item.id())));
        node.toggleClass("excluded", Boolean(excluded));
      }
      for (const edge of network.edges()) {
        edge.toggleClass("excluded", edge.source().hasClass("excluded") || edge.target().hasClass("excluded"));
      }
      for (const item of network.elements()) {
        item.toggleClass("selected", item.id() === selection);
        item.toggleClass("out-of-focus", Boolean(near && !near.contains(item)));
      }
    });
    $("focus").setAttribute("aria-pressed", String(focus));
    $("focus").disabled = !focus && (!selected?.length || selected.hasClass("excluded"));
    $("focus").textContent = focus ? "Clear focus" : "Focus selection";
    const index = rootIndex(scenarioFor(scenarioId));
    for (const control of $("sequence").querySelectorAll("button[data-sequence-index]")) {
      control.setAttribute("aria-current", String(index === Number(control.dataset.sequenceIndex)));
    }
  }

  function renderFilters() {
    $("filter-list").replaceChildren();
    if (!visibleGraph) return;
    for (const { item } of visibleGraph.nodes) {
      const id = "n:" + item.id;
      const label = element("label");
      const input = element("input");
      input.type = "checkbox";
      input.checked = !hiddenNodes().has(id);
      input.addEventListener("change", () => {
        if (input.checked) hiddenNodes().delete(id);
        else hiddenNodes().add(id);
        updateGraphControls();
        renderInspector();
      });
      label.append(input, element("span", item.label));
      $("filter-list").append(label);
    }
  }

  function addValue(parent, title, value) {
    if (!value) return;
    parent.append(element("h3", title + " · " + value.format), element("pre", value.text));
  }

  function addDetails(parent, item, nodes) {
    parent.append(element("h4", item.problem ?? (item.kind
      ? "What does " + item.label + " do here?" : "What moves on this call?")));
    if (item.description) parent.append(element("p", item.description));
    if (item.kind) {
      addValue(parent, "Structure", item.schema);
      if (item.code) {
        addValue(parent, "Code", { format: item.code.language, text: item.code.source });
        parent.append(element("p", item.code.why));
      }
    } else {
      const label = (id) => nodes.find((entry) => entry.item.id === id)?.item.label ?? id;
      parent.append(element("p", label(item.from) + " → " + label(item.to)));
      addValue(parent, "Request or message", item.request);
      addValue(parent, "Response", item.response);
    }
    if (item.evidence?.length) {
      const list = element("ul");
      for (const source of item.evidence) {
        const li = element("li");
        if (source.url) {
          const link = element("a", source.label);
          link.href = source.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          li.append(link);
        } else li.textContent = source.label;
        list.append(li);
      }
      parent.append(element("h3", "Source"), list);
    }
  }

  function renderInspector() {
    const select = $("selection");
    const panel = $("inspector");
    select.replaceChildren();
    panel.replaceChildren();
    const empty = element("option", "Choose an item");
    empty.value = "";
    select.append(empty);
    const records = indexRecords(visibleGraph);
    for (const [id, { item }] of records) {
      const option = element("option", (kindNames[item.kind] ?? "Call") + " · " + item.label);
      option.value = id;
      option.hidden = network?.getElementById(id).hasClass("excluded") ?? false;
      select.append(option);
    }
    const record = records.get(selection);
    panel.parentElement.dataset.selected = String(Boolean(record));
    select.value = record ? selection : "";
    if (!record) {
      panel.append(element("p", "What happens at this point? Select a node or arrow to inspect it."));
      return;
    }
    panel.append(element("p", kindNames[record.item.kind] ?? "Call"), element("h3", record.item.label));
    if (record.state && record.state !== "same") panel.append(element("span", record.state, "tag " + record.state));
    if (record.item.detail || record.before?.detail) {
      const actions = element("div", undefined, "row actions");
      actions.append(button("Open " + (graphDepth ? "code flow" : "internal flow"), () => openDetail(record.item.id)));
      panel.append(actions);
    }
    if (record.state === "changed") {
      for (const [label, data] of [["Before", record.before], ["After", record.after]]) {
        const section = element("section");
        section.append(element("h3", label));
        if (data.label !== record.item.label) section.append(element("p", data.label));
        addDetails(section, data, visibleGraph.nodes);
        panel.append(section);
      }
    } else {
      addDetails(panel, record.item, visibleGraph.nodes);
    }
    if (record.item.kind) {
      addNavigation(panel, "Inside this service", visibleGraph.nodes
        .filter(({ item }) => item.parent === record.item.id), "n:");
      addNavigation(panel, "Calls for this node", visibleGraph.edges
        .filter(({ item }) => item.from === record.item.id || item.to === record.item.id), "e:");
    }
  }

  function addNavigation(panel, title, entries, prefix) {
    if (!entries.length) return;
    const section = element("section", undefined, "direct");
    section.append(element("h3", title));
    for (const { item } of entries) {
      const id = prefix + item.id;
      const control = button(item.label, () => choose(id));
      control.disabled = network.getElementById(id).hasClass("excluded");
      section.append(control);
    }
    panel.append(section);
  }

  function choose(id, reveal = false, index = null) {
    const record = visibleGraph && indexRecords(visibleGraph).get(id);
    if (id && !record) return;
    if (tour && (selection !== id || index !== null)) {
      tour = undefined;
      renderTour(scenarioFor(scenarioId));
    }
    selection = id || null;
    if (graphDepth === 0) sequenceIndex = index;
    if (!selection && !trail.length) focus = false;
    if (focus && selection) focusPaths = pathsForSelection();
    if (reveal && network) {
      const selected = network.getElementById(id);
      hiddenNodes().delete(id);
      selected.ancestors().forEach((item) => hiddenNodes().delete(item.id()));
      focus = false;
      renderFilters();
      if (network.zoom() < .67) network.zoom(.67);
      network.center(selected);
    }
    updateGraphControls();
    renderInspector();
    updateStatus(scenarioFor(scenarioId));
    renderPosition(scenarioFor(scenarioId));
    saveLocation();
  }

  function pathsForSelection() {
    const selected = selection && network?.getElementById(selection);
    if (!selected?.length) return [];
    const nodes = selected.isEdge() ? selected.connectedNodes() : selected;
    const paths = [...new Set(Array.from(nodes).flatMap((node) => node.data("paths")))];
    const retained = focusPaths.filter((path) => paths.includes(path));
    if (graphDepth && retained.length) return retained;
    const scenario = scenarioFor(scenarioId);
    const step = scenario.sequence[rootIndex(scenario)];
    return !graphDepth && step?.path ? [step.path] : paths;
  }

  function updateStatus(scenario) {
    const message = !scenario ? "This use case is absent in this revision."
      : trail.length > graphDepth ? "This level is absent in this revision. Showing the nearest available level."
      : visibleGraph && selection && !indexRecords(visibleGraph).has(selection)
        ? "The selected item is absent in this revision." : "";
    $("status").textContent = message;
    $("status").hidden = !message;
  }

  function activeGraphs(scenario) {
    return mode === "before" || (mode === "diff" && !map.scenarios.includes(scenario))
      ? map.base.graphs : map.graphs;
  }

  function rootIndex(scenario) {
    if (tour) return tour.stops[tour.index].rootStep;
    const steps = scenario.sequence;
    const selectedStep = steps[sequenceIndex];
    if (selectedStep?.node && (trail[0] === selectedStep.node || selection === "n:" + selectedStep.node)) {
      return sequenceIndex;
    }
    if (trail[0]) return steps.findIndex((step) => step.node === trail[0]);
    const item = selection && indexRecords(visibleGraph).get(selection)?.item;
    if (!item) return -1;
    if (item.step) return item.step - 1;
    const anchor = item.to ?? item.id;
    return steps.findIndex((step) => step.node === anchor);
  }

  function renderPosition(scenario) {
    const recap = $("recap");
    const body = recap.querySelector("div");
    body.replaceChildren();
    recap.hidden = !scenario || !visibleGraph;
    $("position").hidden = recap.hidden;
    const intro = $("level-intro");
    const graph = scenario && activeGraphs(scenario)[graphId];
    intro.hidden = !graphDepth || !graph;
    intro.querySelector("h3").textContent = graph?.problem ?? "What happens inside this operation?";
    intro.querySelector("p").textContent = graph?.description ?? "";
    $("current-question").hidden = true;
    if (recap.hidden) return;
    const steps = scenario.sequence;
    const index = rootIndex(scenario);
    const levels = ["Network", "Data and handlers", "Code"];
    const level = levels[Math.min(graphDepth, 2)];
    const place = index < 0 ? "Overview · " + steps.length + " steps"
      : "Flow step " + (index + 1) + " of " + steps.length;
    $("position").textContent = level + " · " + place + (focus ? " · Focused path" : "");
    const local = graphDepth && selection && graph?.sequence?.find((step) => "n:" + step.node === selection);
    const current = tour?.stops[tour.index] ?? (local || steps[index]);
    if (current && !tour) {
      $("current-question").textContent = current.question;
      $("current-question").hidden = false;
    }
    const add = (question, answer) => {
      if (answer) body.append(element("strong", question), element("p", answer));
    };
    add(scenario.problem ?? "What are we trying to do?", scenario.goal);
    if (index > 0) add("What had to happen first?", steps[index - 1].answer);
    if (current) add(current.question, current.answer);
    if (graphDepth) add(graph?.problem ?? "What part of the flow is open?", graph?.description ??
      $("breadcrumbs").lastElementChild.textContent);
    const next = tour ? tour.stops[tour.index + 1] : steps[index + 1];
    add(next ? "What happens next?" : "What is the result?", next?.question ?? steps.at(-1)?.answer);
  }

  function moveTour(index) {
    tour.index = index;
    const stop = tour.stops[index];
    const scenario = scenarioFor(scenarioId);
    const graphs = activeGraphs(scenario);
    trail = stop.path;
    sequenceIndex = stop.rootStep;
    selection = stop.node ? "n:" + stop.node : null;
    focus = Boolean(selection);
    let graph = graphs[scenario.graph];
    for (const id of trail) graph = graphs[graph.nodes.find((node) => node.id === id).detail];
    const paths = graph.nodes.find((node) => node.id === stop.node)?.paths ?? [];
    focusPaths = stop.focusPath ? [stop.focusPath] : paths;
    drillHistory.length = 0;
    render();
    $("guide-step").querySelector("h3")?.focus();
  }

  function endTour() {
    const previous = tour.previous;
    drillHistory.splice(0, drillHistory.length, ...tour.previousHistory);
    tour = undefined;
    restoreView(previous);
    $("guide-start").focus();
  }

  function renderTour(scenario) {
    $("guide").hidden = !scenario?.sequence.length;
    if ($("guide").hidden) return;
    const level = $("guide-level");
    const card = $("guide-step");
    const start = $("guide-start");
    card.replaceChildren();
    card.hidden = !tour;
    level.disabled = Boolean(tour);
    start.hidden = Boolean(tour);
    start.disabled = !planWalkthrough(scenario, activeGraphs(scenario), level.value).length;
    if (!tour) return;
    const stop = tour.stops[tour.index];
    const levelName = { network: "Network", data: "Data and handlers", code: "Code" }[stop.kind];
    const heading = element("h3", stop.question);
    heading.tabIndex = -1;
    card.append(element("p", "Walkthrough step " + (tour.index + 1) + " of " + tour.stops.length + " · " + levelName),
      heading, element("p", stop.answer));
    const last = tour.index + 1 === tour.stops.length;
    const next = button(last ? "Finish walkthrough" : "Next step", () => last ? endTour() : moveTour(tour.index + 1));
    if (stop.check) {
      const answers = element("div", undefined, "row");
      const feedback = element("p");
      feedback.setAttribute("role", "status");
      next.disabled = !tour.passed.has(tour.index);
    for (const choice of stop.check.choices) {
        answers.append(button(choice, () => {
          const correct = choice === stop.check.answer;
          if (correct) tour.passed.add(tour.index);
          next.disabled = !tour.passed.has(tour.index);
          feedback.textContent = correct ? "You found it." : "Read the answer above and try again.";
        }));
      }
      card.append(element("h4", stop.check.question), answers, feedback);
    }
    const previous = button("Previous step", () => moveTour(tour.index - 1));
    previous.disabled = tour.index === 0;
    card.append(previous, next, button("Exit walkthrough", endTour));
  }

  function render() {
    const scenario = scenarioFor(scenarioId);
    const path = resolvePath(scenario);
    renderNavigation(scenario, path);
    renderPosition(scenario);
    renderTour(scenario);
    $("board").hidden = !visibleGraph;
    $("filters").hidden = !visibleGraph;
    updateStatus(scenario);
    $("legend").replaceChildren(element("span", "Arrows show call or data direction."));
    if (mode === "diff") {
      for (const [label, state] of [["Added", "added"], ["Changed", "changed"], ["Removed", "removed"]]) {
        $("legend").append(element("span", label, "tag " + state));
      }
    }
    renderCanvas(scenario);
    renderFilters();
    if (visibleGraph) {
      updateGraphControls();
      renderInspector();
    }
    saveLocation();
  }

  document.title = map.title;
  $("title").textContent = map.title;
  $("problem").textContent = map.problem ?? "What problem does this system help solve?";
  $("intro").hidden = !map.description;
  $("intro").textContent = map.description ?? "";
  $("revisions").hidden = !map.revisions?.length;
  for (const revision of map.revisions ?? []) {
    $("revisions").querySelector("ul").append(element("li", revision.label + " · " + revision.base + " → " + revision.head));
  }
  $("modes").hidden = !map.base;
  for (const key of modes) {
    const control = button(key[0].toUpperCase() + key.slice(1), () => {
      mode = key;
      focus = false;
      focusPaths = [];
      tour = undefined;
      drillHistory.length = 0;
      render();
    });
    buttons.set(key, control);
    $("modes").append(control);
  }
  $("selection").addEventListener("change", (event) => choose(event.currentTarget.value));
  $("fit").addEventListener("click", () => network?.fit(network.elements(":visible"), 35));
  function zoomBy(factor) {
    if (!network) return;
    network.zoom({level: network.zoom() * factor,
      renderedPosition: {x: network.width() / 2, y: network.height() / 2}});
  }
  $("zoom-out").addEventListener("click", () => zoomBy(1 / 1.25));
  $("zoom-in").addEventListener("click", () => zoomBy(1.25));
  $("focus").addEventListener("click", () => {
    focus = !focus;
    focusPaths = focus ? pathsForSelection() : [];
    updateGraphControls();
    renderInspector();
    renderPosition(scenarioFor(scenarioId));
  });
  $("back").addEventListener("click", () => {
    tour = undefined;
    if (drillHistory.length) restoreView(drillHistory.pop());
    else openDepth(graphDepth - 1);
    $("selection").focus();
  });
  $("guide-level").addEventListener("change", () => renderTour(scenarioFor(scenarioId)));
  $("guide-start").addEventListener("click", () => {
    const scenario = scenarioFor(scenarioId);
    const stops = planWalkthrough(scenario, activeGraphs(scenario), $("guide-level").value);
    if (!stops.length) return;
    tour = { stops, index: 0, previous: viewState(), previousHistory: [...drillHistory], passed: new Set() };
    moveTour(0);
  });
  render();
})();
