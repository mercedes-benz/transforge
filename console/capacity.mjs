// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const cpu = value => new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value / 1000);
const compactCpu = value => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value / 1000);
const time = value => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export function scaleEvents(history) {
  return history.flatMap((sample, index) => {
    if (!index) return [];
    const previous = history[index - 1];
    return [["nodes", "Nodes"], ["runners", "Running Codex AgentRuns"]].flatMap(([key, label]) =>
      sample[key] === previous[key] ? [] : [
        `${label} scaled ${sample[key] > previous[key] ? "up" : "down"} at ${time(sample.at)}: ${previous[key]} → ${sample[key]}`,
      ]);
  }).reverse().slice(0, 5);
}

function sparkline(doc, history, key, label) {
  const element = name => doc.createElementNS("http://www.w3.org/2000/svg", name);
  const svg = element("svg");
  svg.setAttribute("viewBox", "0 0 152 28");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${label} over time: ${history.map(sample => sample[key]).join(", ")}`);
  const max = Math.max(1, ...history.map(sample => sample[key]));
  const first = history[0].at, span = Math.max(1, history.at(-1).at - first);
  const line = element("polyline");
  line.setAttribute("points", history.map(sample => `${2 + 148 * (sample.at - first) / span},${26 - 24 * sample[key] / max}`).join(" "));
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "2");
  svg.append(line);
  return svg;
}

export function renderCapacity(doc, menu, data) {
  const summary = menu.querySelector("summary"), panel = menu.querySelector("section");
  const el = (tag, text, style) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (style) node.className = style;
    return node;
  };
  if (!data?.available) {
    summary.textContent = "Capacity unavailable";
    summary.setAttribute("aria-label", "Capacity unavailable");
    summary.removeAttribute("title");
    panel.replaceChildren(el("p", "Capacity unavailable"));
    return;
  }
  const [previous, latest] = data.history.slice(-2);
  const trend = key => !latest || latest[key] === previous[key] ? "" : latest[key] > previous[key] ? " ↑" : " ↓";
  const runners = trend("runners"), nodes = trend("nodes");
  const counted = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const label = `Capacity: ${data.runtime}; ${counted(data.runners.running, "running Codex AgentRun")}; ${cpu(data.requested)} CPU requested in ${data.namespace} / ${cpu(data.allocatable)} CPU allocatable; ${counted(data.nodes, "node")}` +
    (runners ? `; running Codex AgentRuns scaled ${runners === " ↑" ? "up" : "down"} at the last sample` : "") +
    (nodes ? `; nodes scaled ${nodes === " ↑" ? "up" : "down"} at the last sample` : "");
  summary.replaceChildren(el("span", `${data.runtime} · ${counted(data.runners.running, "runner")}${runners} · ${compactCpu(data.requested)}/${compactCpu(data.allocatable)} CPU · ${counted(data.nodes, "node")}${nodes}`));
  summary.setAttribute("aria-label", label);
  summary.setAttribute("title", label);
  const heading = el("h2", [data.runtime, data.cluster].filter(Boolean).join(" · "));
  const runnerLine = runners => `AgentRuns: ${runners.running} running · ${runners.pending} pending; pods: ${runners.podsRunning} running · ${runners.podsPending} pending`;
  panel.replaceChildren(heading, el("p", `${cpu(data.allocatable)} CPU allocatable · ${data.ready} ready, schedulable nodes`),
    el("p", `${cpu(data.requested)} CPU requested in ${data.namespace} on these nodes`),
    el("h3", "Codex runners · your access"), el("p", runnerLine(data.runners)));
  if (data.namespaceRunners) panel.append(el("h3", `All Codex runners in ${data.namespace}`), el("p", runnerLine(data.namespaceRunners)));
  const pools = el("ul");
  for (const pool of data.pools) {
    const bounds = [pool.min !== undefined && `min ${pool.min}`, pool.max !== undefined && `max ${pool.max}`].filter(Boolean).join(" / ");
    pools.append(el("li", `${pool.name}: ${pool.nodes} nodes · ${pool.ready} ready · ${cpu(pool.allocatable)} CPU${bounds ? ` · Autoscaler ${bounds}` : ""}`));
  }
  panel.append(el("h3", "Node pools"), data.pools.length ? pools : el("p", "No nodes reported"), el("h3", "Recent scaling"));
  if (data.history.length < 2) { panel.append(el("p", "Waiting for more samples.")); return; }
  const graphs = el("div", undefined, "capacity-graphs");
  for (const [key, label] of [["nodes", "Nodes"], ["runners", "Running AgentRuns"]]) {
    const figure = el("figure");
    figure.append(el("figcaption", label), sparkline(doc, data.history, key, label));
    graphs.append(figure);
  }
  panel.append(graphs);
  const events = el("ul");
  for (const event of scaleEvents(data.history)) events.append(el("li", event));
  panel.append(events.childElementCount ? events : el("p", "No scale changes in this window."));
}

export function setupCapacity(doc, api) {
  const menu = doc.querySelector("#capacity-menu");
  let active = false;
  async function update() {
    if (active) return;
    active = true;
    try { renderCapacity(doc, menu, await api("/api/capacity")); }
    catch { renderCapacity(doc, menu, undefined); }
    finally { active = false; }
  }
  menu.addEventListener("toggle", () => { if (menu.open) void update(); });
  globalThis.setInterval(() => { if (!doc.hidden) void update(); }, 30_000);
  void update();
}
