// Implements operator.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { card, detail, el, fileUrl, format } from "./detail.mjs";

/** Returns telemetry Header. */
export function telemetryHeader({ workersActive, runWorkersActive, jobsActive, sample, queueDepth, tokens }, runStatus, turns, expanded, egressIsolation) {
  const { used, budget, models, byModel, candidateRun, estimatedTakeoverTokens } = tokens;
  const head = el("div", undefined, "telemetry-grid");
  const cell = (title, stat, caption) => {
    const node = el("section");
    node.append(el("small", title), el("strong", stat));
    if (caption) node.append(el("small", caption));
    head.append(node);
    return node;
  };
  const run = cell("Run status", (runStatus ?? "unknown").toLowerCase().replace(/[-_]/g, " "),
    egressIsolation === "unenforced" ? "egress isolation: unenforced" : undefined);
  run.classList.add("run-status");
  cell("Crossplane workers", format(workersActive), `${format(runWorkersActive)} for this run`);
  cell("Active kind jobs", format(jobsActive), "kind-tf4 · tf4 namespace");
  cell("Workflow queue", queueDepth == null ? "Unavailable" : format(queueDepth), "Awaiting dispatch");
  const measured = sample ? new Date(sample.at).toLocaleString() : "No sample recorded";
  cell("CPU / Memory", sample ? `${format(Math.round(sample.cpu))} mCPU / ${format(Math.round(sample.memory / 1048576))} MiB` : "—", measured);
  const spend = cell("Model & token budget", candidateRun ? "Replayed candidate" : `${format(used)} / ${format(budget)}`);
  spend.classList.add("token-widget");
  spend.append(el("small", candidateRun ? `${models.primary} · ${models.secondary}` :
    [models.primary, models.secondary].map(model => `${model}: ${format(byModel[model] ?? 0)}`).join(" · ")));
  if (candidateRun) {
    const caption = el("small", "Generation tokens spent in ");
    const link = el("a", candidateRun);
    link.href = `/?run=${encodeURIComponent(candidateRun)}`;
    caption.append(link);
    spend.append(caption);
  } else if (budget) {
    const meter = el("progress");
    meter.max = budget;
    meter.value = Math.min(used, budget);
    meter.setAttribute("aria-label", "Raw token budget consumed");
    spend.append(meter);
  }
  if (byModel["other / unspecified"]) spend.append(el("small", `${format(byModel["other / unspecified"])} other / unspecified`));
  if (estimatedTakeoverTokens) spend.append(el("small", `${format(estimatedTakeoverTokens)} estimated raw tokens charged for interrupted turns (reserved allowance)`));
  const detail = el("details", undefined, "token-details");
  detail.open = !!expanded;
  detail.append(el("summary", "Turn usage"));
  const recorded = turns.filter(turn => turn.usage && (turn.model || turn.runtime === "codex"));
  if (recorded.length) {
    const entries = el("ul");
    entries.append(...recorded.map(turn => {
      const usage = turn.usage;
      const uncached = format(usage.input - usage.cached + usage.output);
      const item = el("li", `${turn.label} · ${turn.model ?? "Model not recorded"} · ${format(usage.input + usage.output)} / ${format(turn.budget)} raw tokens · ${uncached}${turn.uncachedBudget ? ` / ${format(turn.uncachedBudget)}` : ""} uncached + output`);
      if (turn.telemetry?.length) {
        const requests = el("ol");
        const details = el("details");
        details.append(el("summary", "Model requests and tool calls"), requests);
        let index = 0;
        for (const event of turn.telemetry) requests.append(el("li", event.kind === "tool" ? `Tool: ${event.tool}` :
          `Request ${++index}: ${format(event.input)} input · ${format(event.cached)} cached · ${format(event.output)} output · ${format(event.reasoning)} reasoning (included in output)`));
        item.append(details);
      }
      return item;
    }));
    detail.append(entries);
  } else detail.append(el("p", "No model turns recorded for this run."));
  detail.append(el("small", "ACU and cost: not recorded"));
  spend.append(detail);
  return head;
}

function parityCards(summary) {
  const section = el("section", undefined, "engine-section");
  const header = el("header", undefined, "evidence-heading");
  const title = el("div");
  title.append(el("p", "PARITY EVIDENCE", "eyebrow"), el("h2", "Parity engines"));
  header.append(title, el("span", "Recorded evidence", "evidence-badge"));
  section.append(header, el("p", "Evidence from existing runs · each engine identifies its comparison reference.", "evidence-summary"));
  const grid = el("div", undefined, "engine-grid");
  for (const engine of summary.parityEngines) {
    const tile = el("article", undefined, "engine-card");
    tile.append(el("h3", engine.title), el("p", engine.result ?? "No recorded evidence for this run.", "engine-result"),
      el("p", engine.reference, "muted"));
    if (engine.notes?.length) {
      const more = el("details");
      const rows = el("ul");
      rows.append(...engine.notes.map(note => el("li", note)));
      more.append(el("summary", "Recorded checks"), rows);
      tile.append(more);
    }
    if (engine.image && engine.sourceRun) {
      const image = el("a", "Open recorded image");
      image.href = fileUrl(engine.sourceRun, engine.image);
      image.target = "_blank";
      image.rel = "noopener";
      tile.append(image, el("br"));
    }
    if (engine.sourceRun && engine.sourceRun !== summary.id) {
      const evidence = el("a", `Evidence run: ${engine.sourceRun}`);
      evidence.href = `/?run=${encodeURIComponent(engine.sourceRun)}`;
      tile.append(evidence);
    }
    grid.append(tile);
  }
  section.append(grid);
  const links = el("div", undefined, "preview-links");
  for (const { title, url } of summary.previews) {
    const link = el("a", title);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    links.append(link);
  }
  section.append(links);
  return section;
}

/** Returns approval Form. */
export function approvalForm(approve, version, allowed) {
  const form = el("form", undefined, "actions");
  const reason = el("input");
  reason.required = true;
  reason.maxLength = 500;
  reason.placeholder = "Approval reason";
  reason.setAttribute("aria-label", "Approval reason");
  const submit = el("button", "Approve assets");
  submit.disabled = reason.disabled = !allowed;
  const footer = el("footer", undefined, "step-footer");
  footer.append(submit);
  form.append(reason, footer);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!allowed) return;
    submit.disabled = true;
    try { await approve(reason.value, version); } finally { submit.disabled = false; }
  });
  return card("Asset approval", form, el("p", allowed ? "Record the reason for this approval." :
    "Only approvers and administrators can approve assets.", "action-note"));
}

const actionLabels = { retry: "Retry", "retry-failed-step": "Retry from failed step",
  promote: "Promote", resume: "Resume", "start-deferred-parity": "Start Parity" };
const prerequisites = {
  retry: "Requires an eligible failed conversion checkpoint or a recorded parity failure and committed tuning change.",
  "retry-failed-step": "Requires a failed live conversion with a frozen review and candidate checkpoint.",
  promote: "Requires a recorded candidate eligible for a new promotion attempt.",
  resume: "Requires a suspended workflow.",
  "start-deferred-parity": "Requires a verified source-only checkpoint awaiting live parity.",
};

/** Run Action Controls. */
export function runActionControls(summary, session, act, actions = ["retry", "promote", "resume"]) {
  return actions.map(action => {
    const label = actionLabels[action];
    const button = el("button", label);
    button.type = "button";
    const authorized = ["resume", "start-deferred-parity"].includes(action) ? (session.canLaunch ?? session.canApprove) : session.canApprove;
    const allowed = authorized && summary.availableActions?.includes(action);
    button.disabled = !allowed;
    if (!allowed) button.title = authorized ? prerequisites[action] : "Your role cannot perform this action.";
    else button.addEventListener("click", async () => {
      button.disabled = true;
      try { await act(action, summary.stateVersion); } finally { button.disabled = false; }
    });
    return button;
  });
}

/** Returns step Evidence. */
export function stepEvidence(summary, evidence, step) {
  const nodes = [];
  const project = !step || ["inventory", "prepare"].includes(step.id);
  const parityEngines = summary.parityEngines.filter(engine => !step || engine.step === step.id);
  if (parityEngines.length) nodes.push(parityCards({ ...summary, parityEngines }));
  if (project && evidence.inventory) {
    const { raw, provisional, planned, unassigned, unresolved, blocking } = evidence.inventory;
    const panel = card("Legacy inventory coverage",
      el("p", `${planned} planned units · ${unassigned} unassigned paths · ${unresolved} unresolved references`),
      el("p", "Provisional / raw discovery (not passing parity)", "muted"));
    const counts = el("ul");
    for (const [kind, total] of Object.entries(raw))
      counts.append(el("li", `${kind}: ${provisional[kind] ?? "—"} / ${total}`));
    panel.append(counts, el("p", `Publication blocked: ${blocking.join(", ")}`));
    nodes.push(panel);
  }
  nodes.push(...detail(evidence, step && { ...step, panels: step.panels.filter(panel => panel !== "timeline") }));
  if (project && evidence.assetReceipt?.length) nodes.push(card("Run asset receipt", ...evidence.assetReceipt.map(item => {
    const file = el("details");
    file.append(el("summary", item.path), el("p", `SHA-256: ${item.sha256}`), el("pre", item.contents));
    return file;
  })));
  return nodes;
}
