// Implements workspace steps.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el, fileUrl } from "./detail.mjs";

const presentation = [
  ["inventory", "Discover the source and establish what the run must cover.", "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"],
  ["nfr", "Review integration assumptions and lock the contract before legacy access.", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 13h8m-8 4h5"],
  ["auth", "Authenticate in the remote legacy browser before the run continues.", "M9 9V6a3 3 0 0 1 6 0v3M5 9h14v12H5zm7 5v3"],
  ["replay", "Match discovered legacy screens and actions to candidate behavior.", "M5 12h14m-4-4 4 4-4 4M5 6h7M5 18h7"],
  ["convert", "Track candidate generation against the frozen source and contract.", "m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"],
  ["validate", "Compare independently verified baseline and candidate results.", "M12 3v17M5 21h14M4 7h16M4 7l-3 7h6zm16 0-3 7h6z"],
  ["promote", "Inspect release readiness and promote only an eligible candidate.", "M12 15V3m-5 5 5-5 5 5M4 13v8h16v-8"],
];

const fallback = presentation[0][2];
const aliases = new Map([["project", "inventory"], ["signin", "auth"], ["crawl", "replay"],
  ["generate", "convert"], ["parity", "validate"], ["publish", "promote"]]);
const phaseLabel = { done: "Done", active: "Active", blocked: "Blocked", locked: "Locked", deferred: "Deferred", evidence: "Evidence", action: "Action needed", "not-produced": "Not produced yet" };
const gates = new Map([
  ["waiting_auth", ["Sign in to legacy", "legacy:sign-in"]], ["ready", ["Resume the run", "legacy:sign-in"]],
  ["waiting_source_only", ["Confirm source-only conversion"]],
  ["waiting_nfr_contract", ["Review NFR contract"]],
  ["waiting_operator_decisions", ["Review operator decisions", "operator-decisions:", "operator-review"]],
  ["waiting_replay_allowlist", ["Approve crawl paths", "legacy:lock-crawl-allowlist"]],
  ["waiting_replay_manifest", ["Approve replay mapping", "legacy:lock-replay"]],
  ["waiting_mutation_approval", ["Review mutations"]],
  ["waiting_legacy_contract", ["Freeze the conversion contract", "twin:contract-freeze"]],
  ["waiting_twin_contract", ["Freeze the twin contract", "twin:contract-freeze"]],
  ["waiting-for-assets-approval", ["Approve assets"]],
  ["waiting_deferred_parity", ["Start deferred parity"]], ["waiting_deferred_promotion", ["Review publication"]],
]);
const operationTitles = new Map([
  ["operator-decisions:", "Record operator decisions"], ["legacy:lock-crawl-allowlist", "Approve crawl paths"],
  ["legacy:replay-discovery", "Discover legacy workflows"], ["legacy:lock-replay", "Approve replay mapping"],
]);
const substepPhase = { passed: "done", running: "active", failed: "blocked", pending: "locked" };
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/;

/** Returns step Href. */
export function stepHref(run, step) {
  return `#/run/${encodeURIComponent(run)}/${encodeURIComponent(step)}`;
}

/** Returns step Route. */
export function stepRoute(hash) {
  const [, run, step] = /^#\/run\/([^/]+)\/([^/]+)$/.exec(hash) ?? [];
  if (slug.test(run ?? "") && slug.test(step ?? "")) return { run, step };
}

/** Returns workspace Steps. */
function architectureSubsteps(step, workflow, evidence) {
  if (!evidence) return [];
  const rows = [];
  const add = (title, file, available) => rows.push({ title, evidence: true, phase: available ? "done" : "not-produced",
    ...(available && { href: fileUrl(evidence.id, file) }) });
  const reports = evidence.architectureReports ?? [];
  const files = evidence.architecture ?? [];
  if (step.substeps?.some(item => item.id === "inventory:deterministic-plan"))
    add("Architecture contract", "inventory/architecture-contract.json", reports.includes("inventory/architecture-contract.json"));
  if (step.id === "convert" && (reports.length || step.substeps?.some(item => item.id === "twin:contract-freeze")))
    add("Architecture contract verification", "inventory/architecture-verdict.json", reports.includes("inventory/architecture-verdict.json"));
  for (const [stage, side, diagramProduced, presentationProduced] of [["architecture", "baseline", true, false],
    ["implement", "baseline", false, true], ["parity", "candidate", true, true]]) {
    if (workflow !== "tf4.twin-generate") continue;
    if (step.id !== stage) continue;
    const diagram = `architecture-${side}.svg`, presentation = `architecture-${side}-presentation.svg`;
    if (diagramProduced) add(`${side === "baseline" ? "Baseline" : "Verified candidate"} architecture diagram`, diagram, files.includes(diagram));
    if (presentationProduced) add("Architecture presentation", presentation, files.includes(presentation));
  }
  return rows;
}

export function workspaceSteps(summary, evidence) {
  const steps = summary.steps ?? [];
  const gate = gates.get(summary.runStatus);
  const waiting = summary.waiting || summary.progress?.failed || summary.progress?.stopped ? undefined :
    steps.find(step => step.status === "waiting_approval") ??
    ((gate || summary.availableActions?.includes("promote")) && steps.find(step => step.id === summary.currentStep));
  return steps.map(step => {
    const [, purpose, icon = fallback] = presentation.find(([id]) => id === step.id) ?? [];
    const action = step === waiting && !["failed", "blocked", "skipped"].includes(step.status);
    const [title, operation, route = step.id] = gate ?? (summary.availableActions?.includes("promote") ?
      ["Review publication"] : ["Review this step"]);
    const substeps = (step.substeps ?? []).map(item => ({
      ...item, title: operationTitles.get(item.id) ?? item.id.replace(/[:_-]+/g, " ").trim(),
      phase: substepPhase[item.status] ?? "locked", ...(item.reused && { reused: true }),
    }));
    if (action) {
      const row = { id: operation ?? "operator-action", title, phase: "action", route };
      const index = operation ? substeps.findIndex(item => item.id === operation) : -1;
      if (index < 0) substeps.unshift(row);
      else substeps[index] = row;
    }
    substeps.push(...architectureSubsteps(step, summary.workflow, evidence));
    return { ...step, purpose, icon, substeps, ...(step.reused && { reused: true }),
      phase: action ? "action" : step.status === "passed" ? "done" : step.status === "failed" || step.status === "blocked" ? "blocked" :
        step.status === "skipped" ? "deferred" : step.status === "pending" || step.status === "waiting_approval" ? "locked" : "active" };
  });
}

export function stepCompletion(steps) {
  return { done: steps.filter(step => step.phase === "done").length, total: steps.length };
}

export function findWorkspaceStep(steps, id) {
  return steps.find(step => step.id === id) ?? steps.find(step => step.id === aliases.get(id));
}

export function architectureViews(architecture = []) {
  const views = [["baseline", "Current architecture"], ["candidate", "Target architecture"]];
  return views.flatMap(([side, title]) => architecture.includes(`architecture-${side}.svg`) ? [{
    id: `architecture-${side}`, architectureSide: side, title, panels: ["architecture"],
    icon: fallback, phase: "evidence", purpose: "View and download architecture evidence. This is not a verification gate.",
  }] : []);
}

/** Returns current Workspace Step. */
export function currentWorkspaceStep(steps, summary) {
  return steps.find(step => step.phase === "action") ?? steps.find(step => step.phase === "active" || step.phase === "blocked") ??
    findWorkspaceStep(steps, summary.currentStep) ?? steps[0];
}

export function operatorReviewStep(steps, current) {
  return steps.find(step => step.id === "replay")?.id ?? current?.id;
}

function stepIcon(step) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = globalThis.document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }))
    icon.setAttribute(key, value);
  const path = globalThis.document.createElementNS(ns, "path");
  path.setAttribute("d", step.icon);
  icon.append(path);
  return icon;
}

export function stepBadge(phase, reused = false) {
  const badge = el("span", undefined, `step-badge phase-${phase}${reused ? " phase-reused" : ""}`);
  if (phase === "action") {
    const icon = el("span", "⚠");
    icon.setAttribute("aria-hidden", "true");
    badge.append(icon);
  }
  badge.append(el("span", reused && phase === "done" ? "Reused (100%)" : phaseLabel[phase]));
  return badge;
}

function substepList(run, rows, inSidebar) {
  const list = el("ul", undefined, "substep-list");
  for (const row of rows) {
    const item = el("li", undefined, `substep phase-${row.phase}`);
    const label = row.href ? Object.assign(el("a", row.title), { href: row.href }) :
      row.route && (inSidebar || row.route === "operator-review")
        ? Object.assign(el("a", row.title), { href: stepHref(run, row.route) }) : el("span", row.title);
    const direct = row.route && row.route !== "operator-review";
    if (direct && inSidebar) label.addEventListener("click", event => {
      const action = globalThis.document.querySelector("#step-action");
      if (!action) return;
      event.preventDefault();
      action.focus();
    });
    item.append(label, stepBadge(row.phase, row.reused));
    if (direct && !inSidebar) {
      const action = Object.assign(el("button", "Go to action"), { type: "button" });
      action.addEventListener("click", () => globalThis.document.querySelector("#step-action")?.focus());
      item.append(action);
    }
    list.append(item);
  }
  return list;
}

export function stepSubsteps(run, step) {
  if (!step.substeps?.length) return;
  const section = el("section", undefined, "step-substeps card");
  section.append(el("h3", "Sub-steps"), substepList(run, step.substeps, false));
  return section;
}

/** Returns workspace Rail. */
export function workspaceRail(run, steps, selected, choose) {
  return steps.flatMap((step, index) => {
    const button = el("button", undefined, "step-button");
    button.type = "button";
    button.dataset.step = step.id;
    button.dataset.phase = step.phase;
    if (selected === step.id) button.setAttribute("aria-current", "step");
    button.setAttribute("aria-label", step.phase === "evidence" ? step.title : `Step ${index + 1}: ${step.title} · ${phaseLabel[step.phase]}`);
    const marker = el("span", undefined, "step-marker");
    marker.append(stepIcon(step));
    const title = el("strong", step.title);
    if (step.phase !== "evidence") title.prepend(el("small", `Step ${index + 1}`, "step-index"));
    button.append(marker, title, stepBadge(step.phase, step.reused));
    button.addEventListener("click", () => choose(stepHref(run, step.id)));
    if (selected !== step.id || !step.substeps?.length) return [button];
    const children = Object.assign(el("details", undefined, "sidebar-substeps"), { open: true });
    children.append(el("summary", "Sub-steps"), substepList(run, step.substeps, true));
    return [button, children];
  });
}

/** Returns step Heading. */
export function stepHeading(step, index, total, ring) {
  const header = el("header", undefined, "step-header");
  const marker = el("span", undefined, "step-header-icon");
  marker.append(stepIcon(step));
  const copy = el("div");
  const title = Object.assign(el("h2", step.title), { tabIndex: -1 });
  copy.append(el("p", step.phase === "evidence" ? "EVIDENCE" : `STEP ${index + 1} OF ${total}`, "eyebrow"), title);
  if (step.purpose) copy.append(el("p", step.purpose, "muted"));
  const status = el("div", undefined, "step-header-status");
  status.append(stepBadge(step.phase), ...(ring ? [ring] : []));
  header.append(marker, copy, status);
  return header;
}
