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
  waiting_operator_decisions: ["Operator decisions required", "crawl"],
  waiting_replay_allowlist: ["Crawl approval required", "crawl"],
  waiting_replay_manifest: ["Replay mapping approval required", "replay"],
  waiting_mutation_approval: ["Mutation review required", "parity"],
  "waiting-for-assets-approval": ["Asset approval required"],
};

/** Run Notice. */
export function runNotice(summary, current) {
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
export function renderNoticeBar(node, history, run) {
  const current = history.active(run);
  const entries = history.entries();
  const key = JSON.stringify([run, current, entries]);
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  const open = Boolean(node.querySelector("details")?.open);
  const message = el("div", undefined, "run-notice-message");
  message.setAttribute("aria-live", "polite");
  if (current) {
    const dismiss = el("button", "Dismiss");
    dismiss.type = "button";
    dismiss.addEventListener("click", () => { history.dismiss(current.id); renderNoticeBar(node, history, run); });
    message.append(noticeLink(current), dismiss);
  } else message.append(el("span", "No active notices"));
  const details = el("details");
  details.open = open;
  const list = el("ul");
  for (const item of entries) {
    const row = el("li");
    row.append(noticeLink(item), el("small", `${item.run}${item.at ? " · " + new Date(item.at).toLocaleTimeString() : ""}`));
    list.append(row);
  }
  details.append(el("summary", `Notification history (${entries.length})`), list);
  node.replaceChildren(message, details);
  node.hidden = false;
}

const countLabel = (count, total, label) => `${count}${total === undefined ? "" : "/" + total} ${label}`;
const clock = value => value ? new Date(value).toLocaleTimeString() : "—";
const elapsed = value => {
  const seconds = Math.max(0, Math.floor(value / 1000));
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return `${hours ? hours + "h " : ""}${minutes ? minutes + "m " : ""}${seconds % 60}s`;
};
/** Returns progress Details. */
export function progressDetails(progress, step) {
  if (step === "crawl" && progress.crawl) {
    const { discovered, visited, frontier, blockedMutations, at } = progress.crawl;
    return { text: `${discovered} discovered · ${visited} visited · ${frontier} in frontier · ${blockedMutations} blocked mutations`, at };
  }
  if (step === "generate" && progress.generation) {
    const { slices, waves, slicesTotal, wavesTotal, at } = progress.generation;
    return { value: slices, total: slicesTotal, text: [countLabel(slices, slicesTotal, "slices completed"),
      countLabel(waves, wavesTotal, "waves completed")].join(" · "), at };
  }
  if (step === "parity" && progress.parity) {
    const { passed, total } = progress.parity;
    return { value: passed, total, text: countLabel(passed, total, "checks passed") };
  }
  return {};
}

function bar(label, value, total, text, status) {
  const row = el("div", undefined, "run-progress-row");
  const meter = el("progress");
  meter.setAttribute("aria-label", label);
  if (total > 0 && value <= total) { meter.max = total; meter.value = value; }
  else if (status) meter.value = 0;
  row.append(el("strong", label), meter, el("span", [text, status].filter(Boolean).join(" · ")));
  return row;
}

/** Render Run Progress. */
export function renderRunProgress(node, summary, steps, step, now = Date.now()) {
  steps = steps.filter(item => item.phase !== "evidence");
  const data = summary.progress ?? {};
  const detail = progressDetails(data, step.id);
  const states = { done: "Complete", locked: "Not started", deferred: "Deferred", evidence: "Not a gate" };
  const status = data.stopped ? "Stopped" : data.failed ? "Failed" : "";
  const stepStatus = states[step.phase] ?? (step.phase === "blocked" ? status || "Failed" : "");
  const terminal = data.finished ?? (status && data.updated);
  const finished = steps.filter(item => item.phase === "done").length;
  const timing = `Elapsed: ${data.started ? elapsed((terminal ? Number(new Date(terminal)) : now) - data.started) : "—"} · Last updated: ${clock(detail.at ?? data.updated)}`;
  const key = JSON.stringify([summary.id, step.id, detail, finished, steps.length, status, stepStatus, timing]);
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.dataset.state = status.toLowerCase();
  node.replaceChildren(
    bar("Run progress", finished, steps.length, countLabel(finished, steps.length, "steps complete"), status),
    bar("Step progress", detail.value ?? (step.phase === "done" ? 1 : undefined), detail.total ?? (step.phase === "done" ? 1 : undefined),
      detail.text ?? (step.phase === "active" && !status ? "No measured total yet" : undefined), stepStatus),
    el("small", timing));
}
