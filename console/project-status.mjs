// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el, format } from "./detail.mjs";
import { humanState, link } from "./portfolio.mjs";
import { stepBadge, stepCompletion, stepHref } from "./workspace-steps.mjs";

export const reviewRoute = "operator-review";
export const resultsRoute = "results";

export function wallTime(progress, now = Date.now()) {
  const { started, finished } = progress ?? {};
  if (!Number.isFinite(started) || started < 0 || (finished ?? now) < started) return;
  const minutes = Math.floor(((finished ?? now) - started) / 60_000);
  return minutes < 1 ? "< 1 min" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function telemetryPills(container, summary) {
  const { tokens, runWorkersActive } = summary.telemetry ?? {};
  const values = [["Tokens", tokens?.candidateRun ? "Replayed" : tokens?.used == null ? "—" : format(tokens.used)],
    ["Cost", "Not recorded"], ["Active runs", runWorkersActive == null ? "—" : format(runWorkersActive)],
    ["Wall time", wallTime(summary.progress) ?? "—"]];
  container.replaceChildren(...values.map(([label, value]) => {
    const pill = el("span", undefined, "telemetry-pill");
    pill.append(el("span", label), el("strong", value));
    return pill;
  }));
}

export function statusModel(summary, steps, current, notice, canApprove) {
  const blocked = steps.find(step => step.phase === "blocked");
  const blockers = [summary.failureMessage ?? (blocked && `${blocked.title ?? "A workflow step"} needs attention.`),
    summary.workspaceTakeoverDenial].filter(Boolean);
  const pending = steps.find(step => step.phase === "action");
  const action = summary.runStatus === "waiting_operator_decisions" && canApprove ? reviewRoute : pending?.id ?? notice?.step ?? current?.id;
  return { title: notice?.title ?? pending?.substeps.find(item => item.phase === "action")?.title ??
    (blockers.length ? "Review blockers" : "No operator action reported"), action, blockers,
    ...stepCompletion(steps) };
}

function stagePercent(summary, item) {
  if (item.phase === "done" || item.reused) return 100;
  if (item.phase === "locked" || item.phase === "deferred") return 0;
  const gen = summary?.progress?.generation;
  if (item.id === "convert" && gen?.slicesTotal > 0) return Math.min(100, Math.round(100 * (gen.slices ?? 0) / gen.slicesTotal));
  const parity = summary?.progress?.parity;
  if (item.id === "validate" && parity?.total > 0) return Math.min(100, Math.round(100 * (parity.passed ?? 0) / parity.total));
  const rows = (item.substeps ?? []).filter(row => !row.evidence);
  if (rows.length) return Math.round(100 * rows.filter(row => row.phase === "done").length / rows.length);
  return item.phase === "active" ? 50 : 0;
}

function renderStatus(node, summary, model, cta) {
  const gen = summary?.progress?.generation;
  const activeStep = (summary?.steps ?? []).find(s => s.status === "running" || s.status === "waiting_approval");
  const ticker = gen?.slicesTotal
    ? `Slices: ${gen.slices ?? 0}/${gen.slicesTotal} (${Math.round(100 * (gen.slices ?? 0) / gen.slicesTotal)}%)${activeStep ? ` · Stage: ${activeStep.title}` : ""}`
    : activeStep ? `Active stage: ${activeStep.title} (${humanState(summary?.runStatus)})` : undefined;
  const key = JSON.stringify([summary.id, model, cta, ticker]);
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  const lead = el("div");
  lead.append(el("p", "REQUIRED ACTION", "eyebrow"), el("h2", model.title));
  if (cta) lead.append(cta === reviewRoute ? link("Open operator review", stepHref(summary.id, cta), "primary-link") :
    link("Open active step", stepHref(summary.id, cta), "primary-link"));
  const results = el("div");
  results.append(el("p", "KEY RESULTS", "eyebrow"), el("strong",
    model.total ? `${model.done} of ${model.total} stages complete (${Math.round(100 * model.done / model.total)}%)` : "No verified step results recorded yet"));
  if (ticker) results.append(el("p", ticker, "stage-ticker"));
  const block = el("div");
  block.append(el("p", "BLOCKERS", "eyebrow"));
  if (model.blockers.length) {
    const list = el("ul");
    list.append(...model.blockers.map(message => el("li", message)));
    block.append(list);
  } else block.append(el("span", "No explicit blockers recorded", "muted"));
  node.replaceChildren(lead, results, block);
}

export function projectOverview(doc, { project, selected, session, summary, steps = [], step, current, notice, reviewing, reviewStep, results }) {
  const find = id => doc.querySelector(`#${id}`);
  const hasProject = Boolean(project || selected), hasRun = Boolean(summary);
  const crumb = find("project-crumb"), meta = find("project-meta"), stepper = find("project-stepper");
  const status = find("project-status"), resultsLink = find("project-results-link");
  const canReview = summary?.runStatus === "waiting_operator_decisions";
  const title = project?.name ?? selected ?? "Projects";
  const section = reviewing ? "Operator review" : results ? "Results" : undefined;
  const detailsUrl = project ? `/?project=${encodeURIComponent(project.id)}${selected ? "&run=" + encodeURIComponent(selected) : ""}` :
    selected ? `/?run=${encodeURIComponent(selected)}` : "/";
  find("run-title").textContent = section ?? title;
  find("workflow-kind").textContent = hasProject ? "PROJECT WORKSPACE" : "MODERNIZATION PORTFOLIO";
  crumb.hidden = !hasProject;
  crumb.replaceChildren(link("Home", "/"), el("span", "/"),
    section ? link(title, detailsUrl) : el("strong", title),
    ...(section ? [el("span", "/"), el("strong", section)] : []));
  meta.hidden = !hasProject;
  meta.replaceChildren(...[project?.kind === "twin" ? "Twin generation" : project ? "Modernization" : undefined,
    summary?.playbookId, summary?.targetStack && (summary.targetStack.dotnet ?
      `.NET ${summary.targetStack.dotnet} · ASP.NET Core ${summary.targetStack.aspnetCore} · React ${summary.targetStack.react}` :
      `Java ${summary.targetStack.java} · Spring Boot ${summary.targetStack.springBoot} · React ${summary.targetStack.react}`),
    project?.revision && `Configured source ${project.revision.slice(0, 12)}`, selected].filter(Boolean)
    .map(value => el("span", value)), ...(hasRun ? [el("span", humanState(summary.runStatus), "project-chip")] : []));
  find("project-navigation").hidden = !hasProject;
  find("home-navigation").hidden = hasProject;
  find("open-launcher").hidden = !session?.canLaunch;
  find("new-project-run").hidden = !session?.canLaunch;
  find("project-details-link").href = detailsUrl;
  find("project-run-controls").hidden = !hasProject || Boolean(section);
  find("active-run").disabled = !hasRun;
  find("project-results").hidden = !results;
  resultsLink.hidden = !hasRun;
  if (hasRun) resultsLink.href = stepHref(summary.id, resultsRoute);
  if (results) resultsLink.setAttribute("aria-current", "page");
  else resultsLink.removeAttribute("aria-current");
  find("run-layout").hidden = !hasRun;
  status.hidden = !hasRun || Boolean(reviewing);
  stepper.hidden = !hasRun || Boolean(section) || !steps.length;
  if (!hasRun) return;
  const key = JSON.stringify([summary.id, steps, step?.id, summary.progress?.generation]);
  if (stepper.dataset.key !== key) {
    stepper.dataset.key = key;
    stepper.replaceChildren(...steps.map((item, i) => {
      const pct = stagePercent(summary, item);
      const tile = link("", stepHref(summary.id, item.id), `roadmap-tile phase-${item.phase}${item.reused ? " phase-reused" : ""}`);
      if (item.id === step?.id) tile.setAttribute("aria-current", "step");
      const label = item.reused ? "Reused (100%)" :
        { done: "Complete (100%)", blocked: `${pct}% · Needs attention`, active: `${pct}% · Active`, locked: "0% · Upcoming", deferred: "Deferred" }[item.phase];
      const bar = el("div", undefined, "stage-bar");
      const fill = el("span", undefined, "stage-bar-fill");
      fill.setAttribute("style", `width:${pct}%`);
      bar.append(fill);
      tile.append(el("span", String(i + 1), "roadmap-number"), el("strong", item.title),
        item.phase === "action" ? stepBadge("action") : el("small", label), bar);
      return tile;
    }));
  }
  const model = statusModel(summary, steps, current, notice, session?.canApprove);
  if (!status.hidden) renderStatus(status, summary, model, canReview && model.action !== reviewRoute ? reviewStep : model.action);
}
