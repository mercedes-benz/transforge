// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { stepBadge, stepCompletion, workspaceSteps } from "./workspace-steps.mjs";

export const humanState = state => String(state ?? "Unknown").replace(/[-_]/g, " ").toLowerCase();
export function projectStatus(run) {
  const state = humanState(run?.state);
  if (!run) return "Not started";
  if (/^(success|completed|completed partial|promoted)$/.test(state)) return "Completed";
  if (/error|fail|block|cancel|suspend|stop|interrupt/.test(state)) return "Needs attention";
  return "In progress";
}

export function portfolioRows(projects, runs, query = "", status = "") {
  const term = query.trim().toLowerCase();
  return projects.map(project => {
    const history = runs.filter(run => run.project === project.id).sort((a, b) => b.at.localeCompare(a.at));
    return { ...project, history, latest: history[0], status: projectStatus(history[0]) };
  }).filter(row => (!status || status === row.status) && (!term ||
    [row.name, row.id, row.kind].some(value => value.toLowerCase().includes(term))));
}

export function projectProgress(summary) {
  if (summary?.steps?.length) {
    const steps = workspaceSteps(summary);
    return { ...stepCompletion(steps), ...(steps.some(step => step.phase === "action") && { action: true }) };
  }
}

export function link(text, href, className) {
  return Object.assign(el("a", text, className), { href });
}

export function portfolioView(container, getData, launch, summaryFor) {
  const search = Object.assign(el("input"), { type: "search", placeholder: "Search projects…" });
  search.setAttribute("aria-label", "Search projects");
  const filter = el("select");
  filter.setAttribute("aria-label", "Project status");
  for (const status of ["", "Not started", "In progress", "Needs attention", "Completed"])
    filter.append(Object.assign(el("option", status || "All statuses"), { value: status }));
  const tools = el("div", undefined, "portfolio-tools");
  const count = el("p", undefined, "muted");
  count.setAttribute("role", "status");
  const cards = el("div", undefined, "project-grid");
  container.append(tools, count, cards);
  tools.append(search, filter);
  let revision = 0, pending = [];
  async function measure(items, render) {
    for (let i = 0; i < items.length && render === revision && !container.hidden; i += 3)
      await Promise.all(items.slice(i, i + 3).map(async ([row, progress]) => {
        const result = await summaryFor(row.latest);
        if (!result || render !== revision) return;
        const meter = Object.assign(el("progress"), { max: result.total, value: result.done });
        meter.setAttribute("aria-label", "Completed steps");
        progress.replaceChildren(el("span", `${result.done} of ${result.total} steps complete`), meter,
          ...(result.action ? [stepBadge("action")] : []));
      }));
  }
  function draw() {
    const { projects, runs, canLaunch } = getData();
    const rows = portfolioRows(projects, runs, search.value, filter.value);
    pending = [];
    count.textContent = projects.length ? `${rows.length} of ${projects.length} projects` : "No projects are available in this workspace.";
    cards.replaceChildren(...rows.map(row => {
      const card = el("article", undefined, "project-card");
      const header = el("header");
      const href = `/?project=${encodeURIComponent(row.id)}`;
      const title = el("h2");
      title.append(link(row.name, href));
      header.append(title, el("span", row.status, "project-chip"));
      const progress = el("div", row.latest ? "Step progress not yet recorded" : "No run started", "project-progress");
      if (row.latest) pending.push([row, progress]);
      const date = row.latest && new Date(row.latest.at);
      const footer = el("footer");
      footer.append(link("Open project", href));
      if (canLaunch) {
        const start = Object.assign(el("button", "New run"), { type: "button" });
        start.addEventListener("click", () => launch(row.id));
        footer.append(start);
      }
      card.append(header, el("p", row.kind === "twin" ? "Twin generation" : "Modernization", "muted"),
        progress, el("p", `${row.history.length} recent runs${date && Number.isFinite(+date) ? ` · Latest run ${date.toLocaleDateString()}` : ""}`, "muted"), footer);
      return card;
    }));
    draw.refreshProgress();
  }
  draw.refreshProgress = () => void measure(pending, ++revision);
  search.addEventListener("input", draw);
  filter.addEventListener("change", draw);
  return draw;
}

export function runOptions({ runs, project, selected, runPicker }) {
  const scoped = project ? runs.filter(run => run.project === project) : runs;
  const options = scoped.some(run => run.id === selected) || !selected ? scoped : [{ id: selected }, ...scoped];
  runPicker.replaceChildren(...(!selected || !options.length ? [{ id: "" }, ...options] : options).map(({ id, state }) =>
    Object.assign(el("option", id ? [id, state && humanState(state)].filter(Boolean).join(" · ") : "No run selected"), { value: id })));
  if (selected) runPicker.value = selected;
}
