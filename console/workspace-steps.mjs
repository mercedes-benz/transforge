// Implements workspace steps.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

const flow = [
  ["project", "inventory", "Project", "Discover the source and establish what the run must cover.", "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"],
  ["nfr", "nfr", "NFR Contract", "Review integration assumptions and lock the contract before legacy access.", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 13h8m-8 4h5"],
  ["signin", "auth", "Legacy Sign-In", "Authenticate in the remote legacy browser before the run continues.", "M9 9V6a3 3 0 0 1 6 0v3M5 9h14v12H5zm7 5v3"],
  ["crawl", "replay", "Crawl Approval", "Review legacy paths before authorizing read-only discovery.", "M3 6h18M3 12h12M3 18h9m4-3 2 2 4-4"],
  ["replay", "replay", "Replay Mapping", "Match discovered legacy screens and actions to candidate behavior.", "M5 12h14m-4-4 4 4-4 4M5 6h7M5 18h7"],
  ["generate", "convert", "Generate", "Track candidate generation against the frozen source and contract.", "m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"],
  ["parity", "validate", "Parity", "Compare independently verified baseline and candidate results.", "M12 3v17M5 21h14M4 7h16M4 7l-3 7h6zm16 0-3 7h6z"],
  ["publish", "promote", "Publish", "Inspect release readiness and promote only an eligible candidate.", "M12 15V3m-5 5 5-5 5 5M4 13v8h16v-8"],
];

const fallback = flow[0][4];
const phaseLabel = { done: "Done", active: "Active", blocked: "Blocked", locked: "Locked", deferred: "Deferred", evidence: "Evidence" };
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
export function workspaceSteps(summary, operations = [], architecture = []) {
  const enterprise = summary.steps.some(step => step.id === "inventory") &&
    summary.steps.some(step => step.id === "replay");
  const current = summary.currentStep;
  const replayStarted = ["discovering_legacy", "waiting_replay_manifest"].includes(summary.runStatus) ||
    operations.some(step => step.name === "legacy:lock-crawl-allowlist" && step.finished && !step.failed);
  const steps = enterprise ? flow.flatMap(([id, source, title, purpose, icon]) => {
    const step = summary.steps.find(item => item.id === source);
    return step ? [{ ...step, id, source, title, purpose, icon,
      status: current !== "replay" ? step.status :
        id === "crawl" && replayStarted ? "passed" : id === "replay" && !replayStarted ? "pending" : step.status }] : [];
  }) : summary.steps.map(step => ({ ...step, source: step.id,
    icon: flow.find(([id, source]) => id === step.id || source === step.id)?.[4] ?? fallback,
    purpose: "Inspect the work and prerequisites for this workflow step." }));
  const sourceOnly = operations.some(step => step.name === "source-only:record" && step.finished && !step.failed) &&
    !operations.some(step => step.name === "deferred-parity:bind" && step.finished && !step.failed);
  const gated = steps.map(step => ({ ...step, phase: sourceOnly && ["signin", "replay", "parity"].includes(step.id) ? "deferred" :
    sourceOnly && step.id === "crawl" && summary.runStatus !== "waiting_operator_decisions" ? "deferred" : step.status === "passed" ? "done" :
    step.status === "failed" ? "blocked" : step.status === "pending" ? "locked" : "active" }));
  const views = [["baseline", "Current architecture"], ["candidate", "Target architecture"]];
  return [...gated, ...views.flatMap(([side, title]) => architecture.includes(`architecture-${side}.svg`) ? [{
    id: `architecture-${side}`, source: "architecture", architectureSide: side, title, panels: ["architecture"],
    icon: fallback, phase: "evidence", purpose: "View and download architecture evidence. This is not a verification gate.",
  }] : [])];
}

/** Returns current Workspace Step. */
export function currentWorkspaceStep(steps, summary) {
  return steps.find(step => step.phase === "active" || step.phase === "blocked") ??
    steps.findLast(step => step.source === summary.currentStep && step.phase === "done") ??
    steps.find(step => step.source === summary.currentStep) ?? steps[0];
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

function badge(step) {
  return el("span", phaseLabel[step.phase], `step-badge phase-${step.phase}`);
}

/** Returns workspace Rail. */
export function workspaceRail(run, steps, selected, choose) {
  return steps.map((step, index) => {
    const button = el("button", undefined, "step-button");
    button.type = "button";
    button.dataset.step = step.id;
    button.dataset.phase = step.phase;
    if (selected === step.id) button.setAttribute("aria-current", "step");
    button.setAttribute("aria-label", `Step ${index + 1}: ${step.title} · ${phaseLabel[step.phase]}`);
    const marker = el("span", undefined, "step-marker");
    marker.append(stepIcon(step));
    button.append(marker, el("strong", step.title), badge(step));
    button.addEventListener("click", () => choose(stepHref(run, step.id)));
    return button;
  });
}

/** Returns step Heading. */
export function stepHeading(step, index, total) {
  const header = el("header", undefined, "step-header");
  const marker = el("span", undefined, "step-header-icon");
  marker.append(stepIcon(step));
  const copy = el("div");
  const title = Object.assign(el("h2", step.title), { tabIndex: -1 });
  copy.append(el("p", `STEP ${index + 1} OF ${total}`, "eyebrow"), title, el("p", step.purpose, "muted"));
  header.append(marker, copy, badge(step));
  return header;
}
