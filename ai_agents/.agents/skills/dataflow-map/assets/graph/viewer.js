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
  const lesson = URL.canParse(initial.get("lesson") ?? "") ? new URL(initial.get("lesson")) : null;
  const localLesson = lesson?.protocol === "http:" && lesson.hostname === "127.0.0.1"
    && !lesson.username && !lesson.password ? lesson : null;
  let mode = modes.includes(initial.get("view")) ? initial.get("view") : "after";
  let scenarioId = scenarioList.some((item) => item.id === initial.get("case"))
    ? initial.get("case") : (map.scenarios[0] ?? scenarioList[0])?.id;
  let trail = (initial.get("path") ?? "").split("/").filter(Boolean);
  let detailTargets = (initial.get("details") ?? "").split("/");
  let selection = initial.get("select") || null;
  const lessonVersion = initial.get("version");
  const outdatedLesson = lessonVersion && (typeof liveVersion === "undefined" || liveVersion !== lessonVersion);
  if (outdatedLesson) {
    selection = null;
    trail = [];
  }
  let sequenceIndex = initial.has("step") ? Number(initial.get("step")) : null;
  let inlineIndex = null;
  let focus = false;
  let focusPaths = [];
  let tour;
  const drillHistory = [];
  const draggedByGraph = new Map();
  const dragStorage = "service-map:positions:" + location.pathname;
  const tourStorage = "service-map:walkthrough:" + location.pathname;
  if (typeof liveVersion !== "undefined") {
    try {
      for (const [graph, positions] of JSON.parse(sessionStorage.getItem(dragStorage) ?? "[]")) {
        draggedByGraph.set(graph, new Map(positions));
      }
    } catch {}
  }
  let visibleGraph;
  let graphId;
  let graphDepth = 0;
  let network;
  let comparisonBounds;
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

  const highlightTimers = new WeakMap();
  function highlight(node) {
    if (!node) return;
    clearTimeout(highlightTimers.get(node));
    node.classList.remove("updated");
    requestAnimationFrame(() => {
      node.classList.add("updated");
      highlightTimers.set(node, setTimeout(() => node.classList.remove("updated"), 1600));
    });
  }

  function showGraph() {
    const title = $("canvas-title");
    const intro = $("level-intro");
    focusLesson(title, intro.hidden ? title : intro);
    highlight(title);
  }

  function focusLesson(anchor, excerpt) {
    const bounds = anchor.getBoundingClientRect();
    if (bounds.top < $("navigation").getBoundingClientRect().bottom || excerpt.getBoundingClientRect().bottom > innerHeight) {
      updateNavOffset();
      anchor.scrollIntoView({ block: "start" });
    }
    anchor.focus({ preventScroll: true });
  }

  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort()
        .filter((key) => !["evidence", "step", "problem", "paths", "insights"].includes(key))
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

  function missingSnapshot(id) {
    if (!map.base) return;
    if (!map.scenarios.some(item => item.id === id)) return map;
    if (!map.base.scenarios.some(item => item.id === id)) return map.base;
  }

  function incompleteCase(id) {
    const missing = missingSnapshot(id);
    return missing && !Object.hasOwn(missing.absentScenarios ?? {}, id);
  }

  function graphFor(id) {
    const before = map.base?.graphs[id];
    const after = map.graphs[id];
    if (mode === "diff" && !incompleteCase(scenarioId)) {
      if (!before && !after) return null;
      return {
        nodes: compareItems(before?.nodes ?? [], after?.nodes ?? []),
        edges: compareItems(before?.edges ?? [], after?.edges ?? []),
      };
    }
    const graph = mode === "before" || (mode === "diff" && missingSnapshot(scenarioId) === map) ? before : after;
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
      const requested = detailTargets[graphDepth];
      const insight = mode !== "diff" && record?.item.insights?.includes(requested);
      const detail = insight || (requested && [record?.item.detail, record?.before?.detail].includes(requested))
        ? requested : record?.item.detail ?? record?.before?.detail;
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
    if (lessonVersion && !outdatedLesson && selection === initial.get("select") && scenarioId === initial.get("case") && mode === initial.get("view")) {
      fragment.set("version", lessonVersion);
    }
    if (localLesson) {
      for (const key of ["lesson", "lessonCase", "lessonView"]) fragment.set(key, initial.get(key));
    }
    if (trail.length) fragment.set("path", trail.join("/"));
    if (detailTargets.some(Boolean)) fragment.set("details", detailTargets.join("/"));
    if (selection) fragment.set("select", selection);
    if (sequenceIndex !== null) fragment.set("step", sequenceIndex);
    if (typeof liveVersion !== "undefined") {
      try {
        if (tour) {
          const { kind, path, node, rootStep } = tour.stops[tour.index];
          sessionStorage.setItem(tourStorage, JSON.stringify({ scenarioId, mode, kind, path, node, rootStep,
            depth: tour.depth, previous: tour.previous, previousHistory: tour.previousHistory, responses: [...tour.responses] }));
          fragment.set("walkthrough", "1");
        } else sessionStorage.removeItem(tourStorage);
      } catch {}
    }
    history.replaceState(null, "", "#" + fragment.toString());
  }

  function openDetail(nodeId, insight) {
    tour = undefined;
    drillHistory.push(viewState());
    if (!graphDepth) {
      const index = rootIndex(scenarioFor(scenarioId));
      sequenceIndex = index >= 0 ? index : null;
    }
    trail = [...trail.slice(0, graphDepth), nodeId];
    detailTargets = detailTargets.slice(0, graphDepth);
    if (insight) {
      detailTargets[graphDepth] = insight;
      focus = false;
    }
    selection = null;
    inlineIndex = null;
    render();
    showGraph();
  }

  function openDepth(depth) {
    tour = undefined;
    selection = trail[depth] ? "n:" + trail[depth] : null;
    inlineIndex = null;
    trail = trail.slice(0, depth);
    detailTargets = detailTargets.slice(0, depth);
    drillHistory.length = Math.min(drillHistory.length, depth);
    render();
  }

  function viewState() {
    return { trail, detailTargets, selection, sequenceIndex, inlineIndex, focus, focusPaths };
  }

  function restoreView(view) {
    ({ trail, detailTargets, selection, sequenceIndex, inlineIndex, focus, focusPaths } = view);
    render();
  }

  function pickScenario(id) {
    scenarioId = id;
    trail = [];
    detailTargets = [];
    selection = null;
    sequenceIndex = null;
    inlineIndex = null;
    focus = false;
    focusPaths = [];
    tour = undefined;
    drillHistory.length = 0;
    render();
    $("scenarios").querySelector('[aria-current="true"]').focus({ preventScroll: true });
    const heading = $("scenario-title");
    heading.scrollIntoView({ block: "nearest" });
    highlight(heading);
  }

  function renderNavigation(scenario, path) {
    $("scenarios").replaceChildren();
    for (const item of scenarioList) {
      const current = scenarioFor(item.id);
      const control = button((current ?? item).title, () => pickScenario(item.id));
      control.setAttribute("aria-current", String(item.id === scenarioId));
      if (!current) control.append(element("small", incompleteCase(item.id) ? "Not mapped" : "Absent in this revision"));
      $("scenarios").append(control);
    }
    $("scenario-title").textContent = (scenario ?? scenarioList.find((item) => item.id === scenarioId))?.title ?? "";
    $("goal").textContent = scenario?.goal || "";
    $("case-problem").textContent = scenario?.problem ?? scenario?.sequence[0]?.question ?? "";
    $("back").hidden = !graphDepth || Boolean(tour);
    const sequence = $("sequence");
    const list = sequence.querySelector("ol");
    sequence.hidden = Boolean(tour) || mode === "diff" || !scenario?.sequence?.length;
    $("inspector-home").append($("item-inspector"));
    list.replaceChildren();
    for (const [index, item] of (scenario?.sequence ?? []).entries()) {
      const li = element("li", undefined, "sequence-step");
      if (item.node) {
        const answer = element("div", undefined, "step-answer");
        answer.id = "step-answer-" + index;
        answer.hidden = true;
        addStepDetails(answer, { ...item, kind: "network", path: [], focusPath: item.path });
        const actions = element("div", undefined, "row");
        actions.append(button("Show on map", showGraph));
        answer.append(actions, element("div", undefined, "inspect-step"));
        const entry = button(item.question, () => {
          const close = inlineIndex === index;
          const changeDepth = graphDepth > 0;
          if (changeDepth) openDepth(0);
          choose(close ? null : "n:" + item.node, !close, close ? null : index);
          if (changeDepth) sequence.querySelector('[data-sequence-index="' + index + '"]').focus({ preventScroll: true });
          if (!close) highlight($(answer.id));
        });
        entry.dataset.sequenceIndex = index;
        entry.className = "step-toggle";
        entry.setAttribute("aria-controls", answer.id);
        entry.setAttribute("aria-expanded", "false");
        li.append(entry, element("p", item.answer, "step-refresher"), answer);
      } else {
        li.append(element("strong", item.question), element("p", item.answer, "step-refresher"));
      }
      list.append(li);
    }
    $("breadcrumbs").replaceChildren();
    for (const crumb of path) {
      if (crumb.depth > 0) $("breadcrumbs").append(element("span", "›"));
      const current = crumb.depth === graphDepth;
      $("breadcrumbs").append(current ? element("strong", crumb.label)
        : tour ? element("span", crumb.label) : button(crumb.label, () => openDepth(crumb.depth)));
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
    { selector: "node.flashing", style: { "border-color": "#e7faff", "border-width": 5 } },
    { selector: "edge.flashing", style: { "line-color": "#e7faff", "target-arrow-color": "#e7faff", "width": 4 } },
    { selector: ".out-of-focus", style: { "opacity": .19 } },
    { selector: "node:parent.out-of-focus", style: { "opacity": .32 } },
    { selector: ".excluded", style: { "display": "none" } },
  ];

  function indexRecords(graph) {
    return new Map([...graph.nodes.map((entry) => ["n:" + entry.item.id, entry]),
      ...graph.edges.map((entry) => ["e:" + entry.item.id, entry])]);
  }

  function displayLabel(node) {
    const endpoint = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/\S+)$/.exec(node.label);
    if (!endpoint) return node.label.replace(/([\w$]{13,18})(?=[\w$]{5,})/g, "$1\n");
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

  function nodeBounds(node, padding = 0) {
    const { x1, x2, y1, y2 } = node.boundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false });
    return { x1: x1 - padding, x2: x2 + padding, y1: y1 - padding, y2: y2 + padding };
  }

  function overlapsUnrelatedNode(node) {
    const bounds = nodeBounds(node, 8);
    const relatives = node.union(node.ancestors()).union(node.descendants());
    return network.nodes().difference(relatives).some((other) => {
      if (other.hasClass("excluded")) return false;
      const box = nodeBounds(other);
      return bounds.x1 < box.x2 && bounds.x2 > box.x1 && bounds.y1 < box.y2 && bounds.y2 > box.y1;
    });
  }

  function routeEdges() {
    const nodes = network.nodes().filter((node) => !node.hasClass("excluded"));
    const bounds = new Map(Array.from(nodes, (node) => [node.id(), nodeBounds(node, 15)]));
    const groups = new Map();
    for (const edge of network.edges()) {
      if (edge.isLoop() || edge.hasClass("excluded")) continue;
      const key = [edge.source().id(), edge.target().id()].sort().join("/");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(edge);
    }
    network.batch(() => {
      for (const edges of groups.values()) {
        for (const [index, edge] of edges.entries()) {
          const endpoints = edge.connectedNodes();
          const relatives = endpoints.union(endpoints.ancestors()).union(endpoints.descendants());
          const obstacles = Array.from(nodes.difference(relatives), (node) => bounds.get(node.id()));
          const start = edge.source().position();
          const end = edge.target().position();
          const bends = routeAroundNodes(start, end, obstacles);
          const lane = (index - (edges.length - 1) / 2) * 25;
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          const length = Math.hypot(dx, dy);
          if (lane && length && !bends.length) {
            const side = edge.source().id() < edge.target().id() ? lane : -lane;
            const mid = { x: (start.x + end.x) / 2 - side * dy / length,
              y: (start.y + end.y) / 2 + side * dx / length };
            if (obstacles.every((box) => !crossesBox(start, mid, box) && !crossesBox(mid, end, box))) bends.push(mid);
          }
          edge.style(segmentStyles(start, end, bends));
        }
      }
    });
  }

  function renderCanvas(scenario) {
    network?.destroy();
    network = null;
    if (!visibleGraph) return;
    const sequence = graphDepth === 0 ? scenario.sequence : activeGraphs(scenario)[graphId]?.sequence ?? [];
    const order = new Map(sequence.filter((step) => step.node).map((step) => [step.node, sequence.indexOf(step) + 1]));
    const evidenceKind = activeGraphs(scenario)[graphId]?.kind;
    const nodes = visibleGraph.nodes.map(({ item, state }) => ({
      group: "nodes",
      data: { id: "n:" + item.id, kind: item.kind, paths: item.paths ?? [],
        ...(item.parent ? { parent: "n:" + item.parent } : {}),
        display: displayLabel(item) + (state && state !== "same" ? "\n" + state : "") },
      classes: state ?? "",
    }));
    const edges = visibleGraph.edges.map(({ item, state }) => ({
      group: "edges", data: { id: "e:" + item.id, source: "n:" + item.from, target: "n:" + item.to,
        display: evidenceKind ? "" : edgeDisplay(item, order, state) }, classes: state ?? "",
    }));
    const before = map.base?.graphs[graphId];
    const after = map.graphs[graphId];
    const graph = layoutGraph(before, after);
    const sharedSequence = graphDepth === 0
      ? map.scenarios.find(item => item.id === scenarioId)?.sequence
      : after?.sequence;
    const defaults = sharedPositions(graph, sharedSequence ?? sequence, map.layout?.[graphId]);
    const positions = { ...defaults };
    const dragged = draggedByGraph.get(graphId) ?? new Map();
    draggedByGraph.set(graphId, dragged);
    for (const [id, position] of dragged) if (positions[id]) positions[id] = position;
    comparisonBounds = before && after && graph.nodes.length ? layoutBounds(positions) : null;
    network = cytoscape({
      container: $("canvas"), elements: [...nodes, ...edges], style: styles,
      layout: { name: "preset", positions, fit: false },
      minZoom: .15, maxZoom: 2.8, boxSelectionEnabled: false, autounselectify: true,
    });
    for (const [id] of dragged) {
      if (!defaults[id]) continue;
      const node = network.getElementById(id);
      if (node.length && node.union(node.ancestors()).some(overlapsUnrelatedNode)) {
        node.position(defaults[id]);
        dragged.delete(id);
      }
    }
    network.on("tap", "node, edge", (event) => {
      if (!tour) choose(event.target.id());
    });
    let beforeDrag = new Map();
    network.on("grab", "node", ({ target }) => {
      beforeDrag = new Map(Array.from(target.union(target.descendants()).filter((node) => !node.isParent()),
        (node) => [node.id(), { ...node.position() }]));
    });
    network.on("dragfree", "node", ({ target }) => {
      const moving = target.union(target.descendants());
      const collides = moving.union(moving.ancestors()).some(overlapsUnrelatedNode);
      for (const [id, previous] of beforeDrag) {
        const node = network.getElementById(id);
        if (collides) node.position(previous);
        else dragged.set(id, { ...node.position() });
      }
      $("canvas-status").textContent = collides ? "Move the node to an open space." : "";
      if (!collides && typeof liveVersion !== "undefined") {
        try { sessionStorage.setItem(dragStorage, JSON.stringify(Array.from(draggedByGraph, ([id, positions]) => [id, [...positions]]))); } catch {}
      }
      routeEdges();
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
      const stepIndex = Number(control.dataset.sequenceIndex);
      const open = inlineIndex === stepIndex && graphDepth === 0;
      control.setAttribute("aria-current", String(index === stepIndex));
      control.setAttribute("aria-expanded", String(open));
      const answer = $(control.getAttribute("aria-controls"));
      answer.hidden = !open;
      const slot = answer.querySelector(".inspect-step");
      if (open && $("item-inspector").parentElement !== slot) slot.append($("item-inspector"));
    }
    const home = $("inspector-home");
    if ((inlineIndex === null || graphDepth > 0) && $("item-inspector").parentElement !== home) home.append($("item-inspector"));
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
        routeEdges();
      });
      label.append(input, element("span", item.label));
      $("filter-list").append(label);
    }
  }

  function substantial(value) {
    return Boolean(value && (value.length > 160 || value.split("\n").length > 3));
  }

  function addValue(parent, title, value, fold = false) {
    if (!value) return;
    const label = title + " · " + value.format;
    if (fold && substantial(value.text)) {
      const details = element("details", undefined, "payload-details");
      details.append(element("summary", label), element("pre", value.text));
      parent.append(details);
    } else parent.append(element("h4", label), element("pre", value.text));
  }

  function addEvidence(parent, sources) {
    if (!sources?.length) return;
    const list = element("ul");
    for (const source of sources) {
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
    parent.append(element("h4", "Source"), list);
  }

  function otherSnapshotStop(stop) {
    if (!map.base || mode === "diff") return undefined;
    const snapshot = mode === "before" ? map : map.base;
    const scenario = snapshot.scenarios.find((item) => item.id === scenarioId);
    if (!scenario) return undefined;
    return matchWalkthroughStop(stop, planWalkthrough(scenario, snapshot.graphs));
  }

  function addStepDetails(parent, stop) {
    const terms = Object.entries(stop.terms ?? {});
    const other = otherSnapshotStop(stop);
    const comparison = other && other.answer !== stop.answer;
    if (!terms.length && !stop.example?.length && !stop.failure && !comparison) return;

    const details = element("div", undefined, "lesson-details");
    if (terms.length) {
      const definitions = element("dl");
      for (const [term, meaning] of terms) definitions.append(element("dt", term), element("dd", meaning));
      details.append(element("h4", "What do these terms mean?"), definitions);
    }
    if (stop.example?.length) {
      const expanded = stop.example.length > 1 || stop.example.some((state) => substantial(state.text));
      const examples = element(expanded ? "details" : "div", undefined, "payload-details");
      examples.append(element(expanded ? "summary" : "h4", expanded ? "See example data and sources" : "What data can I follow?"));
      for (const state of stop.example) {
        const excerpt = element("section");
        addValue(excerpt, state.address, state);
        addEvidence(excerpt, state.evidence);
        examples.append(excerpt);
      }
      details.append(examples);
    }
    if (stop.failure) {
      details.append(element("h4", "Where would the obvious approach fail?"),
        element("p", stop.failure.attempt), element("p", stop.failure.outcome));
    }
    if (comparison) {
      details.append(element("h4", "What changes between revisions?"));
      const passages = mode === "before" ? [stop.answer, other.answer] : [other.answer, stop.answer];
      const versions = element("dl");
      for (const [index, title] of ["Before", "After"].entries()) {
        versions.append(element("dt", title), element("dd", passages[index]));
      }
      details.append(versions);
    }
    parent.append(details);
  }

  function addDetails(parent, item, nodes) {
    parent.append(element("h4", item.problem ?? (item.kind
      ? "What does " + item.label + " do here?" : "What moves on this call?")));
    if (item.description) parent.append(element("p", item.description));
    if (item.kind) {
      addValue(parent, "Structure", item.schema, true);
      if (item.code) {
        addValue(parent, "Code", { format: item.code.language, text: item.code.source }, true);
        parent.append(element("p", item.code.why));
      }
    } else {
      const label = (id) => nodes.find((entry) => entry.item.id === id)?.item.label ?? id;
      parent.append(element("p", label(item.from) + " → " + label(item.to)));
      addValue(parent, "Request or message", item.request, true);
      addValue(parent, "Response", item.response, true);
    }
    addEvidence(parent, item.evidence);
  }

  function renderInspector() {
    const select = $("selection");
    const panel = $("inspector");
    select.replaceChildren();
    panel.replaceChildren();
    const stepInspection = Boolean(tour) || inlineIndex !== null;
    $("selection-control").hidden = stepInspection;
    const records = indexRecords(visibleGraph);
    if (!stepInspection) {
      const empty = element("option", "Choose an item");
      empty.value = "";
      select.append(empty);
      for (const [id, { item }] of records) {
        const option = element("option", (kindNames[item.kind] ?? "Call") + " · " + item.label);
        option.value = id;
        option.hidden = network?.getElementById(id).hasClass("excluded") ?? false;
        select.append(option);
      }
    }
    const record = records.get(selection);
    $("item-inspector").hidden = stepInspection && !record;
    panel.parentElement.dataset.selected = String(Boolean(record));
    select.value = record ? selection : "";
    if (!record) {
      panel.append(element("p", "What happens at this point? Select a node or arrow to inspect it."));
      return;
    }
    const kind = activeGraphs(scenarioFor(scenarioId))[graphId]?.kind;
    const role = kind === "trace" ? (record.item.kind ? "Recorded span" : "Parent and child")
      : kind === "candidates" ? (record.item.kind ? "Source candidate" : "Possible call") : kindNames[record.item.kind] ?? "Call";
    panel.append(element("p", role), element("h3", record.item.label));
    if (record.state && record.state !== "same") panel.append(element("span", record.state, "tag " + record.state));
    if (!tour && (record.item.detail || record.before?.detail)) {
      const actions = element("div", undefined, "row actions");
      actions.append(button("Open " + (graphDepth ? "code flow" : "internal flow"), () => openDetail(record.item.id)));
      panel.append(actions);
    }
    if (!tour && mode !== "diff" && record.item.insights?.length) {
      const actions = element("div", undefined, "row actions");
      const graphs = activeGraphs(scenarioFor(scenarioId));
      for (const id of record.item.insights) {
        const graph = graphs[id];
        const title = graph.kind === "trace" ? "Recorded trace" : "Candidate calls";
        actions.append(button(title + " · " + graph.nodes.length + " nodes", () => openDetail(record.item.id, id)));
      }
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
    if (!stepInspection && record.item.kind) {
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
    inlineIndex = index;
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
    if (reveal) routeEdges();
    if (selection) {
      const item = network.getElementById(selection);
      item.addClass("flashing");
      clearTimeout(highlightTimers.get(item[0]));
      highlightTimers.set(item[0], setTimeout(() => item.removeClass("flashing"), 1500));
    }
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
    const message = !scenario ? (incompleteCase(scenarioId) ? "This use case is not mapped in this revision." : "This use case is absent in this revision.")
      : trail.length > graphDepth ? "This level is not mapped in this revision. Showing the nearest available level."
      : visibleGraph && selection && !indexRecords(visibleGraph).has(selection)
        ? "The selected item is not mapped in this revision." : "";
    $("status").textContent = message;
    if (!scenario && !incompleteCase(scenarioId)) addEvidence($("status"), missingSnapshot(scenarioId)?.absentScenarios?.[scenarioId]);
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
    $("position").hidden = !scenario || !visibleGraph;
    const intro = $("level-intro");
    const graph = scenario && (activeGraphs(scenario)[graphId] ?? map.base?.graphs[graphId]);
    intro.hidden = !graphDepth || !graph;
    intro.querySelector("h4").hidden = true;
    $("level-description").textContent = graph?.description ?? "";
    if ($("position").hidden) return;
    const steps = scenario.sequence;
    const index = rootIndex(scenario);
    const levels = ["Network", "Data and handlers", "Code"];
    const level = graph?.kind === "trace" ? "Recorded trace"
      : graph?.kind === "candidates" ? "Candidate calls" : levels[Math.min(graphDepth, 2)];
    const place = index < 0 ? "Overview · " + steps.length + " steps"
      : "Flow step " + (index + 1) + " of " + steps.length;
    $("position").textContent = level + " · " + place + (focus ? " · Focused path" : "");
    $("canvas-title").textContent = graphDepth ? (graph?.problem ?? "What happens at " + $("breadcrumbs").lastElementChild.textContent + "?") : level + " map";
    $("level-origin").textContent = index < 0 ? scenario.title : "From step " + (index + 1) + " · " + steps[index]?.question;
    if (!tour) return;
    const terms = element("dl");
    const add = (label, description) => {
      if (description) terms.append(element("dt", label), element("dd", description));
    };
    const { parent } = tour.stops[tour.index];
    const prior = tour.stops[tour.index - 1];
    const next = tour.stops[tour.index + 1];
    add("What are we trying to do?", scenario.problem ?? scenario.goal);
    add("Which example are we following?", scenario.example);
    add("Where are we?", level + " · " + place + (parent ? " · From " + parent.label : ""));
    if (parent) add("Which question does this detail answer?", parent.question);
    if (prior) add("What did we just learn?", prior.answer);
    if (next) add("What comes next?", next.question);
    else if (!tour.stops[tour.index].check || tour.responses.has(checkKey(tour.stops[tour.index]))) {
      add("What should you remember?", scenario.takeaway ?? steps.at(-1)?.answer);
    }
    body.append(terms);
    if (tour.stops.length > 1) {
      const outline = element("details", undefined, "tour-outline");
      outline.append(element("summary", "All questions · " + (tour.index + 1) + " of " + tour.stops.length));
      const list = element("ol");
      for (const [i, step] of tour.stops.entries()) {
        const item = element("li");
        const text = step.kind === "network" ? step.question
          : (step.kind === "data" ? "Data · " : "Code · ") + step.question;
        if (i < tour.index) item.append(button(text, () => moveTour(i)));
        else item.textContent = text;
        if (i === tour.index) item.setAttribute("aria-current", "step");
        list.append(item);
      }
      outline.append(list);
      body.append(outline);
    }
  }

  function moveTour(index) {
    tour.index = index;
    const stop = tour.stops[index];
    const scenario = scenarioFor(scenarioId);
    const graphs = activeGraphs(scenario);
    trail = stop.path;
    detailTargets = [];
    sequenceIndex = stop.rootStep;
    inlineIndex = null;
    selection = stop.node ? "n:" + stop.node : null;
    focus = Boolean(selection);
    let graph = graphs[scenario.graph];
    for (const id of trail) graph = graphs[graph.nodes.find((node) => node.id === id).detail];
    const paths = graph.nodes.find((node) => node.id === stop.node)?.paths ?? [];
    focusPaths = stop.focusPath ? [stop.focusPath] : paths;
    drillHistory.length = 0;
    render();
    const heading = $("guide-step").querySelector("h3");
    const answer = $("guide-step").querySelector(".lesson-answer:not([hidden]) > p");
    const prompt = $("guide-step").querySelector(".prediction h4");
    const feedback = $("guide-step").querySelector(".prediction-feedback:not(:empty)");
    focusLesson(feedback ?? heading, answer ?? prompt);
    highlight($("guide-step"));
  }

  function endTour() {
    const previous = tour.previous;
    drillHistory.splice(0, drillHistory.length, ...tour.previousHistory);
    tour = undefined;
    restoreView(previous);
    $("guide-start").focus({ preventScroll: true });
  }

  function checkKey(stop) {
    return JSON.stringify([stop.path, stop.node, stop.focusPath, stop.check?.question, stop.check?.answer]);
  }

  function addPrediction(card, answer, stop, next, scenario) {
    const key = checkKey(stop);
    const prediction = element("section", undefined, "prediction");
    const choices = element("div", undefined, "row");
    const feedback = element("p", undefined, "prediction-feedback");
    feedback.tabIndex = -1;
    feedback.setAttribute("role", "status");
    const reveal = button("Show answer", () => submit(null));
    const controls = stop.check.choices.map((choice) => button(choice, () => submit(choice)));
    function paint() {
      const response = tour.responses.get(key);
      const shown = tour.responses.has(key);
      answer.hidden = !shown;
      next.disabled = !shown;
      controls.forEach((control, index) => {
        control.setAttribute("aria-pressed", String(shown && response === stop.check.choices[index]));
        if (shown) control.setAttribute("aria-disabled", "true");
      });
      reveal.hidden = shown;
      if (shown) {
        const result = response === stop.check.answer ? "Correct."
          : response === null ? "Answer." : "That choice takes a different path.";
        const outcome = /[.!?]$/.test(stop.check.answer) ? stop.check.answer : stop.check.answer + ".";
        feedback.textContent = result + " " + outcome
          + (stop.check.explanation ? " " + stop.check.explanation : "");
      }
    }
    function submit(choice) {
      if (tour.responses.has(key)) return;
      tour.responses.set(key, choice);
      paint();
      renderPosition(scenario);
      saveLocation();
      focusLesson(feedback, answer.querySelector("p"));
      highlight(answer);
    }
    choices.append(...controls, reveal);
    prediction.append(element("h4", stop.check.question), choices, feedback);
    card.append(prediction);
    paint();
  }

  function renderTour(scenario) {
    const controls = $("guide-controls");
    const home = tour ? $("navigation") : $("guide-controls-home");
    if (controls.parentElement !== home) home.append(controls);
    $("guide").hidden = mode === "diff" || !scenario?.sequence.length;
    if ($("guide").hidden) return;
    const card = $("guide-step");
    const nav = $("guide-nav");
    const start = $("guide-start");
    card.replaceChildren();
    nav.replaceChildren();
    $("guide-content").hidden = !tour;
    nav.hidden = !tour;
    start.hidden = Boolean(tour);
    const adaptive = $("guide-adaptive");
    adaptive.hidden = !localLesson || Boolean(tour) || scenario.id !== initial.get("lessonCase")
      || mode !== initial.get("lessonView");
    if (!adaptive.hidden) adaptive.href = localLesson.href;
    $("guide-full").hidden = Boolean(tour) || !scenario.sequence.some(step => activeGraphs(scenario)[scenario.graph].nodes.find(node => node.id === step.node)?.detail);
    if (!tour) return;
    const stop = tour.stops[tour.index];
    const levelName = { network: "Network", data: "Data and handlers", code: "Code" }[stop.kind];
    const heading = element("h3", stop.question);
    heading.tabIndex = -1;
    card.append(element("p", "Walkthrough step " + (tour.index + 1) + " of " + tour.stops.length + " · " + levelName), heading);
    const answer = element("div", undefined, "lesson-answer");
    answer.append(element("p", stop.answer));
    addStepDetails(answer, stop);
    const last = tour.index + 1 === tour.stops.length;
    const next = button(last ? "Finish walkthrough" : "Next step", () => last ? endTour() : moveTour(tour.index + 1));
    next.className = "primary";
    if (stop.check) {
      addPrediction(card, answer, stop, next, scenario);
    }
    card.append(answer);
    if (tour.depth !== "all" && !stop.path.length) {
      const expanded = tourStops(scenario, stop.rootStep);
      if (expanded.some(item => item.path.length)) answer.append(button("Trace this step", () => {
        tour.depth = stop.rootStep;
        tour.stops = expanded;
        moveTour(expanded.findIndex(item => item.rootStep === stop.rootStep) + 1);
      }));
    }
    if (stop.path.length && tour.depth !== "all" && !last && tour.stops[tour.index + 1].rootStep !== stop.rootStep) next.textContent = "Continue to question " + (stop.rootStep + 2);
    const previous = button("Previous step", () => moveTour(tour.index - 1));
    previous.disabled = tour.index === 0;
    const showRecap = button("Picture so far", () => {
      $("recap-title").scrollIntoView({ block: "start" });
      $("recap-title").focus({ preventScroll: true });
    });
    nav.append(previous, next, showRecap, button("Exit walkthrough", endTour));
  }

  function renderChanges() {
    const panel = $("changes");
    panel.hidden = mode !== "diff" || !visibleGraph;
    $("goal").hidden = mode === "diff";
    $("case-problem").hidden = mode === "diff";
    if (panel.hidden) return;
    const onlyCase = $("change-scope").value === "case";
    const rows = [];
    const entriesSeen = new Set();
    const incomplete = [];
    for (const item of onlyCase ? [scenarioFor(scenarioId)] : scenarioList) {
      if (incompleteCase(item.id)) {
        const side = missingSnapshot(item.id) === map.base ? "Before" : "After";
        incomplete.push(item.title + " (" + side + " not mapped)");
        continue;
      }
      for (const row of compareGraphChangeRows(map.base.graphs, map.graphs, item.graph)) {
        const key = JSON.stringify([row.group, row.state, row.label, row.before, row.after, row.sources]);
        if (entriesSeen.has(key)) continue;
        entriesSeen.add(key);
        rows.push({ ...row, scenario: item.id });
      }
    }
    $("incomplete").hidden = !incomplete.length;
    $("incomplete").textContent = incomplete.length ? "Excluded from comparison · " + incomplete.join(" · ") : "";
    const schemaRows = compareDatabaseRows(map.base.tables, map.tables);
    const flowRows = rows.filter(row => row.group !== "Example values changed");
    const counts = ["added", "removed", "changed"].map((state) => flowRows.filter((row) => row.state === state).length + " " + state);
    $("changes-summary").textContent = flowRows.length ? counts.join(" · ") + " in the selected flows" : "No confirmed flow changes in this selection.";
    rows.push(...schemaRows);
    const groups = $("change-groups");
    groups.replaceChildren();
    if (!onlyCase) for (const report of map.contracts ?? []) {
      const section = element("section", undefined, "change-group");
      section.append(element("h4", "API contract · " + report.label + " (" + report.changes.length + ")"),
        element("small", "oasdiff compares the two specifications. Flow counts exclude these results."));
      const items = element("ul", undefined, "change-list");
      for (const change of report.changes) {
        const item = element("li", undefined, "change");
        const title = element("p");
        const color = change.severity === "Error" ? "removed" : change.severity === "Warning" ? "changed" : "";
        title.append(element("span", change.severity, "tag " + color), element("strong", change.operation));
        item.append(title, element("small", change.text));
        items.append(item);
      }
      section.append(items);
      groups.append(section);
    }
    for (const group of ["Endpoints", "Calls and transfers", "Data fields", "Database tables and columns · whole review",
      "Storage in this flow", "Other nodes and code", "Example values changed"]) {
      const entries = rows.filter((row) => row.group === group);
      if (!entries.length) continue;
      const examples = group === "Example values changed";
      const section = element(examples ? "details" : "section", undefined, "change-group");
      section.append(element(examples ? "summary" : "h4", group + " (" + entries.length + ")"));
      const items = element("ul", undefined, "change-list");
      for (const row of entries) {
        const item = element("li");
        item.className = "change";
        const title = element("p");
        title.append(element("span", row.state, "tag " + row.state), element("strong", row.label));
        item.append(title);
        if (examples) {
          item.append(element("pre", row.before ?? "—"), element("pre", row.after ?? "—"));
        } else if (substantial(row.before) || substantial(row.after)) {
          const details = element("details", undefined, "payload-details");
          const values = element("div", undefined, "change-values");
          for (const [version, value] of [["Before", row.before], ["After", row.after]]) {
            const snapshot = element("section");
            snapshot.append(element("h5", version), element("pre", value ?? "—"));
            values.append(snapshot);
          }
          details.append(element("summary", "See before and after"), values);
          item.append(details);
        } else if (row.state === "changed") {
          item.append(element("small", (row.before ?? "—") + " → " + (row.after ?? "—")));
        } else {
          const value = row.after ?? row.before;
          if (value && value !== row.label && !row.label.startsWith(value + " · ")) item.append(element("small", value));
        }
        const sources = element("div", undefined, "change-sources");
        for (const [side, label] of [["before", "Before"], ["after", "After"]]) {
          const evidence = row.sources?.[side] ?? [];
          for (const [index, source] of evidence.entries()) {
            const suffix = evidence.length > 1 ? " " + (index + 1) : "";
            if (source.url) {
              const link = element("a", label + " source" + suffix);
              link.title = source.label;
              link.setAttribute("aria-label", link.textContent + " · " + source.label);
              link.href = source.url;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              sources.append(link);
            } else sources.append(element("span", label + " · " + source.label));
          }
        }
        if (sources.childElementCount) item.append(sources);
        if (row.path) {
          item.append(button("Show on map", () => {
            scenarioId = row.scenario;
            trail = row.path.map((step) => step.node);
            detailTargets = row.path.map((step) => step.graph);
            selection = row.selection;
            sequenceIndex = null;
            inlineIndex = null;
            focus = false;
            drillHistory.length = 0;
            render();
            showGraph();
          }));
        }
        items.append(item);
      }
      section.append(items);
      groups.append(section);
    }
  }

  function render() {
    const scenario = scenarioFor(scenarioId);
    const path = resolvePath(scenario);
    renderNavigation(scenario, path);
    renderPosition(scenario);
    renderTour(scenario);
    renderChanges();
    $("board").hidden = !visibleGraph;
    $("filters").hidden = !visibleGraph;
    updateStatus(scenario);
    const kind = scenario && activeGraphs(scenario)[graphId]?.kind;
    $("legend").replaceChildren(element("span", kind === "trace" ? "Arrows point from parent to child spans."
      : kind === "candidates" ? "Arrows point to functions or endpoints the code may call." : "Arrows show call or data direction."));
    if (mode === "diff" && !incompleteCase(scenarioId)) {
      for (const [label, state] of [["Added", "added"], ["Changed", "changed"], ["Removed", "removed"]]) {
        $("legend").append(element("span", label, "tag " + state));
      }
    }
    renderCanvas(scenario);
    renderFilters();
    if (visibleGraph) {
      updateGraphControls();
      renderInspector();
      routeEdges();
      network.fit(comparisonBounds ?? network.elements(":visible"), 35);
    }
    saveLocation();
  }

  document.title = map.title;
  $("title").textContent = map.title;
  $("problem").textContent = map.problem ?? "What problem does this system help solve?";
  $("intro").hidden = !map.description;
  $("intro").textContent = map.description ?? "";
  $("revisions").hidden = !map.revisions?.length;
  $("coverage").hidden = !map.coverage;
  $("coverage").textContent = map.coverage ?? "";
  const reviewSources = $("review-sources");
  for (const [index, revision] of (map.revisions ?? []).entries()) {
    if (revision.url || revision.author) {
      const entry = element("li");
      entry.dataset.revision = index;
      const label = element(revision.url ? "a" : "span", revision.label);
      if (revision.url) label.href = revision.url;
      entry.append(label);
      if (revision.author) entry.append(document.createTextNode(" · " + revision.author));
      reviewSources.append(entry);
      reviewSources.hidden = false;
    }
    $("revisions").querySelector("ul").append(element("li", revision.label + " · " + revision.base + " → " + revision.head));
  }
  $("modes").hidden = !map.base;
  for (const key of modes) {
    const control = button(key[0].toUpperCase() + key.slice(1), () => {
      if (graphDepth && scenarioFor(scenarioId) && activeGraphs(scenarioFor(scenarioId))[graphId]?.kind) {
        selection = "n:" + trail[graphDepth - 1];
        trail = trail.slice(0, graphDepth - 1);
      }
      mode = key;
      inlineIndex = null;
      detailTargets = [];
      focus = false;
      focusPaths = [];
      tour = undefined;
      drillHistory.length = 0;
      render();
      highlight($("navigation"));
      if (mode === "diff" && !$("changes").hidden) {
        $("changes").scrollIntoView({ block: "start" });
        highlight($("changes-title"));
      }
    });
    buttons.set(key, control);
    $("modes").append(control);
  }
  $("selection").addEventListener("change", (event) => {
    choose(event.currentTarget.value);
    highlight($("inspector"));
  });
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
    const origin = inlineIndex === null ? null
      : $("sequence").querySelector('[data-sequence-index="' + inlineIndex + '"]');
    if (origin) {
      focusLesson(origin, origin);
      highlight(origin);
    } else showGraph();
  });
  $("change-scope").addEventListener("change", renderChanges);
  function tourStops(scenario, depth) {
    return planWalkthrough(scenario, activeGraphs(scenario)).filter(stop => depth === "all" || !stop.path.length || stop.rootStep === depth);
  }
  function startTour(depth) {
    const scenario = scenarioFor(scenarioId);
    const stops = tourStops(scenario, depth);
    if (!stops.length) return;
    tour = { stops, depth, index: 0, previous: viewState(), previousHistory: [...drillHistory], responses: new Map() };
    moveTour(0);
  }
  $("guide-start").onclick = () => startTour("overview");
  $("guide-full").onclick = () => startTour("all");
  function updateNavOffset() {
    document.documentElement.style.setProperty("--nav-offset", ($("navigation").offsetHeight + 12) + "px");
  }
  function resumeTour() {
    if (typeof liveVersion === "undefined" || !initial.has("walkthrough")) return false;
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(tourStorage)); } catch { return false; }
    if (!saved || saved.scenarioId !== scenarioId || saved.mode !== mode || mode === "diff") return false;
    const scenario = scenarioFor(scenarioId);
    if (!scenario) return false;
    const depth = saved.depth ?? "all";
    const stops = tourStops(scenario, depth);
    const index = stops.findIndex((stop) => stop.kind === saved.kind && stop.node === saved.node
      && stop.rootStep === saved.rootStep && stop.path.join("/") === saved.path.join("/"));
    if (index < 0) return false;
    tour = { stops, depth, index, previous: saved.previous, previousHistory: saved.previousHistory,
      responses: new Map(saved.responses ?? []) };
    moveTour(index);
    return true;
  }
  if (!resumeTour()) render();
  if (outdatedLesson) {
    $("status").hidden = false;
    $("status").textContent = "The lesson used a different map snapshot. Start a new lesson for this map.";
  } else if (lessonVersion && selection && visibleGraph && indexRecords(visibleGraph).has(selection)) {
    const inspector = $("item-inspector");
    for (const details of inspector.querySelectorAll("details.payload-details")) details.open = true;
    updateNavOffset();
    inspector.scrollIntoView({ block: "start" });
    inspector.focus({ preventScroll: true });
    highlight(inspector);
  }
  new ResizeObserver(updateNavOffset).observe($("navigation"));
})();
