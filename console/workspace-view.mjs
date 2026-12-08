// Implements workspace view.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import { card, el, runLogs } from "./detail.mjs";
import { nfrContractPanel } from "./nfr-contract.mjs";
import { operatorDecisionsPanel } from "./operator-decisions.mjs";
import { mutationApprovalPanel } from "./mutation-approval.mjs";
import { replayReviewPanel } from "./replay-review.mjs";
import { approvalForm, runActionControls, stepEvidence } from "./operator.mjs";
import { vncPanel } from "./vnc.mjs";

/** Returns workspace Content. */
export function workspaceContent({ step, current, summary, evidence, session, api, saved, approve, act }) {
  const actions = summary.availableActions ?? [];
  const isCurrent = !step || step.id === current?.id;
  const action = (!step || step.source === "promote") && actions.includes("promote") ? "promote" :
    isCurrent && actions.includes("start-deferred-parity") ? "start-deferred-parity" :
    isCurrent && actions.includes("retry") ? "retry" :
    isCurrent && actions.includes("resume") ? "resume" : undefined;
  if (action && !(step?.id === "signin" && summary.runStatus === "ready")) {
    const footer = el("footer", undefined, "step-footer");
    footer.append(...runActionControls(summary, session, act, [action]));
    return card("Operator action", el("p", "This action is available for the current run."), footer);
  }
  if (step?.phase === "locked") return card("This step is locked",
    el("p", current && current.id !== step.id ? `Complete ${current.title} before this step becomes available.` :
      "The workflow has not reached this step."));
  if (step?.id === "nfr") return nfrContractPanel(summary, session, api, saved);
  if (step?.id === "signin") {
    if (summary.runStatus === "waiting_source_only") {
      const button = el("button", "Continue Source-only (parity deferred)");
      button.type = "button";
      button.disabled = !session.canLaunch || !actions.includes("source-only");
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await act("source-only", summary.stateVersion); } finally { button.disabled = false; }
      });
      return card("Legacy sign-in will be skipped", el("p", "Live crawl, replay capture, and live baseline parity are deferred. Static and build checks still apply. Any published candidate will be marked unverified."), button);
    }
    if (step.phase === "deferred") return card("Deferred", el("p", "This candidate was generated without a legacy session."));
    return vncPanel(summary, session, act, true) ??
      card("Sign-in requires an operator", el("p", "Your Console role does not have access to the legacy browser."));
  }
  if (step?.phase === "deferred") return card("Deferred", el("p", "Live evidence is not available for this source-only candidate."));
  if (step?.id === "crawl" && summary.runStatus === "waiting_operator_decisions")
    return operatorDecisionsPanel(summary, session, api, saved);
  if ((step?.id === "crawl" && summary.runStatus === "waiting_replay_allowlist") ||
      (step?.id === "replay" && summary.runStatus === "waiting_replay_manifest"))
    return replayReviewPanel(summary, session, api, saved);
  if (["validate", "parity"].includes(step?.source) && summary.runStatus === "waiting_mutation_approval")
    return mutationApprovalPanel(summary, session, api, saved);
  if (evidence.status?.state === "waiting-for-assets-approval" && isCurrent)
    return approvalForm(approve, summary.stateVersion, session.canApprove);

  const text = step?.phase === "blocked" ? "The run stopped at this step. Check Logs and Evidence for the recorded cause." :
    step?.phase === "done" ? "This step is complete. Recorded results are available in Evidence." :
      "No operator action is required here right now. Check the run inspector for progress and recorded results.";
  return card(step?.id === "project" ? "Source and inventory" : "Step status", el("p", text));
}

/** Returns workspace Inspector. */
export function workspaceInspector(summary, evidence, step, session, act, open) {
  const log = runLogs(evidence);
  log.open = open.has("run-logs");
  const artifacts = el("details", undefined, "run-evidence");
  artifacts.open = open.has("run-evidence");
  const content = el("div", undefined, "inspector-content");
  const panels = stepEvidence(summary, evidence, step);
  content.append(...(panels.length ? panels : [el("p", "No separate evidence was recorded for this step.", "muted")]));
  artifacts.append(el("summary", "Evidence"), content);
  const needsSignInPage = ["connecting_legacy", "waiting_auth", "ready", "resuming_legacy"].includes(summary.runStatus) &&
    summary.steps.some(item => item.id === "auth");
  const vnc = step?.id !== "signin" && (summary.vncAvailable || summary.vncRecovering) && !needsSignInPage &&
    vncPanel(summary, session, act);
  return [log, artifacts, vnc].filter(Boolean);
}
