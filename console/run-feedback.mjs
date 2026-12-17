// Implements run feedback.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { stepHref } from "./workspace-steps.mjs";

const gates = {
  waiting_auth: ["Sign-in required", "signin"],
  ready: ["Sign-in verified. Resume Run is available.", "signin"],
  resuming_legacy: ["Resume accepted. Waiting for the workflow to continue.", "signin"],
  waiting_source_only: ["Source-only confirmation required", "signin"],
  waiting_nfr_contract: ["NFR contract approval required", "nfr"],
  waiting_replay_allowlist: ["Crawl approval required", "crawl"],
  waiting_replay_manifest: ["Replay mapping approval required", "replay"],
  waiting_mutation_approval: ["Mutation review required", "parity"],
  "waiting-for-assets-approval": ["Asset approval required"],
};

/** Run Notice. */
export function runNotice(summary, current, reviewStep = current) {
  if (summary.waiting) {
    const { position, active, reason } = summary.waiting;
    const message = reason === "capacity" ? `Waiting for ${active} other ${active === 1 ? "project" : "projects"} to finish` :
      reason === "inventory" ? "Waiting for cluster capacity information" :
      reason === "rollout" ? "Waiting for the worker rollout to finish" : "Waiting for an eligible worker or earlier launch";
    return { event: `queued:${position}:${active}:${reason}`, title: `${message} · Queue position ${position}`, step: current };
  }
  let event, notice;
  if (summary.legacySignIn?.probe?.reason === "page-timeout" && summary.runStatus === "waiting_auth") {
    event = "timeout";
    notice = ["Legacy session timed out. Sign in again.", "signin"];
  } else if (summary.availableActions?.includes("promote")) {
    event = "promote";
    notice = ["Candidate promotion is available for review", "publish"];
  } else if (summary.runStatus === "waiting_operator_decisions") {
    event = summary.runStatus;
    notice = ["Operator decisions required", reviewStep];
  } else if (gates[summary.runStatus]) {
    event = summary.runStatus;
    notice = gates[event];
  } else if (summary.progress?.stopped || summary.progress?.failed) {
    event = summary.progress.stopped ? "stopped" : "failed";
    notice = [event === "stopped" ? "Run stopped" : "Run failed. Review run logs and evidence."];
  } else if (["completed", "completed-partial", "SUCCESS"].includes(summary.runStatus)) {
    event = summary.runStatus;
    notice = [event === "completed-partial" ? "Run completed with deferred work" : "Run completed", "publish"];
  }
  if (notice) return { event, title: notice[0], step: notice[1] ?? current, at: summary.progress?.updated };
}

/** Returns notice History. */
export function noticeHistory() {
  const states = new Map(), history = [];
  let sequence = 0;
  return {
    record(run, notice) {
      if (states.get(run) === notice?.event) return;
      states.set(run, notice?.event);
      if (!notice) return;
      history.unshift({ ...notice, run, id: ++sequence });
      history.length = Math.min(history.length, 10);
    },
    dismiss(id) {
      const notice = history.find(item => item.id === id);
      if (notice) notice.dismissed = true;
    },
    entries() { return history.slice(); },
    active(run) {
      const current = history.find(item => item.run === run && item.event === states.get(run));
      return current?.dismissed ? undefined : current;
    },
  };
}

const noticeLink = item => {
  const link = el("a", item.title);
  link.href = stepHref(item.run, item.step ?? "project");
  return link;
};

/** Render Notice Bar. */
export function renderNotifications(menu, history, run) {
  const node = menu.querySelector("#run-notifications");
  const current = history.active(run);
  const entries = history.entries();
  const key = JSON.stringify([run, current, entries]);
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  menu.querySelector("summary").setAttribute("aria-label", `Notifications (${entries.length})`);
  const count = menu.querySelector(".notification-count");
  count.textContent = String(entries.length);
  count.hidden = entries.length === 0;
  const message = el("div", undefined, "run-notice-message");
  message.setAttribute("aria-live", "polite");
  if (current) {
    const dismiss = el("button", "Dismiss");
    dismiss.type = "button";
    dismiss.addEventListener("click", () => {
      history.dismiss(current.id);
      renderNotifications(menu, history, run);
      menu.querySelector("summary").focus();
    });
    message.append(noticeLink(current), dismiss);
  } else message.append(el("span", "No active notices"));
  const list = el("ul");
  for (const item of entries) {
    const row = el("li");
    row.append(noticeLink(item), el("small", `${item.run}${item.at ? " · " + new Date(item.at).toLocaleTimeString() : ""}`));
    list.append(row);
  }
  node.replaceChildren(message, el("strong", `Notification history (${entries.length})`), list);
}

const countLabel = (count, total, label) => `${count}${total === undefined ? "" : "/" + total} ${label}`;
/** Returns progress Details. */
export function progressDetails(progress, step) {
  if (step === "replay" && progress.crawl) {
    const { discovered, visited, frontier, blockedMutations, at } = progress.crawl;
    return { text: `${discovered} discovered · ${visited} visited · ${frontier} in frontier · ${blockedMutations} blocked mutations`, at };
  }
  if (step === "convert" && progress.generation) {
    const { slices, waves, slicesTotal, wavesTotal, at } = progress.generation;
    return { value: slices, total: slicesTotal, text: [countLabel(slices, slicesTotal, "slices completed"),
      countLabel(waves, wavesTotal, "waves completed")].join(" · "), at };
  }
  if (step === "validate" && progress.parity) {
    const { passed, total } = progress.parity;
    return { value: passed, total, text: countLabel(passed, total, "checks passed") };
  }
  return {};
}

export function stepPercentage(progress, step) {
  if (step.phase === "done") return 100;
  if (step.phase === "locked" || step.phase === "evidence" || step.phase === "deferred") return null;
  const { value, total } = progressDetails(progress ?? {}, step.id);
  if (total > 0 && value >= 0 && value <= total) return Math.round(100 * value / total);
  const rows = (step.substeps ?? []).filter(row => !row.evidence);
  return rows.length ? Math.round(100 * rows.filter(row => row.phase === "done").length / rows.length) : null;
}

export function renderStepProgress(node, value) {
  const label = value === null ? "Step progress not measured" : "Step progress";
  if (node.getAttribute("aria-label") === label && node.getAttribute("aria-valuenow") === (value === null ? null : String(value))) return;
  node.setAttribute("role", "progressbar");
  node.setAttribute("aria-label", label);
  if (value === null) node.removeAttribute("aria-valuenow");
  else node.setAttribute("aria-valuenow", String(value));
  const ns = "http://www.w3.org/2000/svg";
  const svg = globalThis.document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 40 40");
  svg.setAttribute("aria-hidden", "true");
  for (const className of ["ring-track", "ring-value"]) {
    const circle = globalThis.document.createElementNS(ns, "circle");
    for (const [key, item] of Object.entries({ cx: "20", cy: "20", r: "16", pathLength: "100", class: className }))
      circle.setAttribute(key, item);
    if (className === "ring-value") circle.setAttribute("stroke-dasharray", `${value ?? 0} 100`);
    svg.append(circle);
  }
  node.replaceChildren(svg, el("span", value === null ? "—" : `${value}%`));
}
