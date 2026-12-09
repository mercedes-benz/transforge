// Implements console.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { launcher } from "./onboarding.mjs";
import { telemetryHeader } from "./operator.mjs";
import { setupReadiness } from "./readiness.mjs";
import { currentWorkspaceStep, stepHeading, stepRoute, workspaceRail, workspaceSteps } from "./workspace-steps.mjs";
import { workspaceContent, workspaceInspector, workspaceTakeoverControl } from "./workspace-view.mjs";
import { signInVerified, updateSignInVerdict } from "./vnc.mjs";
const doc = globalThis.document;
const list = doc.querySelector("#runs");
const filter = doc.querySelector("#filter");
const notice = doc.querySelector("#notice");
const target = doc.querySelector("#detail");
const inspector = doc.querySelector("#run-inspector");
const rail = doc.querySelector("#step-rail");
const telemetry = doc.querySelector("#telemetry-content");
const telemetryToggle = doc.querySelector("#telemetry-toggle");
const runTitle = doc.querySelector("#run-title");
const workflowKind = doc.querySelector("#workflow-kind");
const runPicker = doc.querySelector("#active-run");
const projectPicker = doc.querySelector("#active-project");
const roadmapToggle = doc.querySelector("#roadmap-toggle");
const initial = new globalThis.URL(globalThis.location.href).searchParams;
const initialRoute = stepRoute(globalThis.location.hash);
let selected = initialRoute?.run ?? initial.get("run");
let selectedStep = initialRoute?.step ?? initial.get("step");
let runs = [];
let activeSummary;
let evidence;
let session;
const feedback = await import("./run-feedback.mjs").catch(() => undefined);
const notices = feedback?.noticeHistory();
let lastPanel = "";
let lastRail = "";
let busy = false;
let detailSequence = 0;

async function api(path, body) {
  const response = await globalThis.fetch(path, body && {
    method: "POST", headers: { "Content-Type": "application/json", "X-TF4-Console": "1" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (response.status === 401 && session?.user && session.mode === "oidc") globalThis.location.reload();
  if (!response.ok) throw Object.assign(new Error(data.error ?? "Request failed."), { status: response.status });
  return data;
}

function message(text, failed = false) {
  notice.textContent = text;
  notice.classList.toggle("notice-error", failed);
}
function renderList() {
  const project = projectPicker.value;
  const projects = [...new Set(runs.flatMap(run => run.project ?? []))].sort();
  projectPicker.replaceChildren(Object.assign(el("option", "All projects"), { value: "" }),
    ...projects.map(name => Object.assign(el("option", name), { value: name })));
  projectPicker.value = projects.includes(project) ? project : "";
  const scoped = projectPicker.value ? runs.filter(run => run.project === projectPicker.value) : runs;
  const options = scoped.some(run => run.id === selected) || !selected ? scoped : [{ id: selected }, ...scoped];
  runPicker.replaceChildren(...options.map(({ id }) => {
    const option = el("option", id);
    option.value = id;
    return option;
  }));
  if (selected) runPicker.value = selected;
  const query = filter.value.trim().toLowerCase();
  const matches = scoped.filter(({ id, state }) => `${id} ${state}`.toLowerCase().includes(query));
  list.replaceChildren(...matches.map(({ id, state }) => {
    const button = el("button");
    button.setAttribute("aria-current", selected === id ? "true" : "false");
    button.append(el("strong", id), el("br"), el("small", state));
    button.addEventListener("click", () => void choose(id));
    return button;
  }));
}

function renderStep(force) {
  if (!activeSummary || !evidence) return;
  const summary = activeSummary;
  runTitle.textContent = summary.id;
  workflowKind.textContent = [summary.workflow, summary.playbookId].filter(Boolean).join(" · ") || "Recorded evidence";
  const steps = workspaceSteps(summary, evidence.workflow?.steps, evidence.architecture);
  const current = currentWorkspaceStep(steps, summary);
  const step = steps.find(item => item.id === selectedStep) ??
    steps.find(item => item.source === selectedStep && item.id === current?.id) ??
    steps.find(item => item.source === selectedStep) ?? current;
  if (feedback) {
    notices.record(summary.id, feedback.runNotice(summary, current?.id));
    feedback.renderNoticeBar(doc.querySelector("#run-notifications"), notices, summary.id);
  }
  const existingProgress = target.querySelector(".run-progress");
  if (step && existingProgress) feedback?.renderRunProgress(existingProgress, summary, steps, step);
  const railKey = JSON.stringify([steps, step?.id, summary.id]);
  if (railKey !== lastRail) {
    lastRail = railKey;
    const entries = workspaceRail(summary.id, steps, step?.id, hash => {
      if (hash !== globalThis.location.hash) globalThis.location.hash = hash;
      if (roadmapToggle.getAttribute("aria-expanded") === "true") roadmapToggle.click();
    });
    rail.replaceChildren(...(entries.length ? entries : [el("p", "No step metadata recorded for this workflow.")]));
  }
  const key = JSON.stringify([summary.id, summary.stateVersion, summary.availableActions, summary.workspaceTakeoverAvailable,
    summary.workspaceTakeoverWarning, summary.workspaceTakeoverDenial, summary.workspaceEditor, summary.vncAvailable,
    summary.vncRecovering, Boolean(summary.legacySignIn?.probe), summary.parityEngines, summary.failureMessage, evidence.architecture, step?.id]);
  updateSignInVerdict(target.dataset.run === summary.id && target.querySelector(".signin-verdict"), summary.legacySignIn,
    signInVerified(summary));
  if (!force && (key === lastPanel || (!summary.failureMessage && step?.id !== "signin" && summary.runStatus !== "ready" && summary.id === target.dataset.run &&
    step?.id === target.dataset.step && target.dataset.workspaceEditor === (summary.workspaceEditor?.state ?? "") &&
    target.dataset.vncRecovering === String(Boolean(summary.vncRecovering)) && (target.contains(doc.activeElement) || target.querySelector("details[open]") ||
      inspector.contains(doc.activeElement) || inspector.querySelector(".vnc-panel[open]"))))) return;
  target.dataset.run = summary.id;
  target.dataset.step = step?.id ?? "";
  target.dataset.vncRecovering = String(Boolean(summary.vncRecovering));
  target.dataset.workspaceEditor = summary.workspaceEditor?.state ?? "";
  lastPanel = key;
  const root = `/api/runs/${encodeURIComponent(summary.id)}`;
  const saved = () => {
    if (summary.id !== selected) return;
    setRunRoute(summary.id);
    return renderDetail(true);
  };
  const act = async (action, stateVersion) => {
    if (summary.id !== selected) return;
    try {
      const { id } = await api(`${root}/${action}`, { stateVersion });
      message(action === "attest-sign-in" ? "Sign-in rechecked." :
        `${{ retry: "Retry", promote: "Promotion", resume: "Resume", "source-only": "Source-only conversion" }[action]} queued for ${id}.`);
      if (summary.id !== selected) return;
      if (id !== selected) await choose(id);
      else if (action === "attest-sign-in") await renderDetail(false);
      else await saved();
    } catch (error) {
      message(error.message, true);
      if (error.status === 409 && selected === summary.id) await renderDetail(true).catch(() => {});
    }
  };
  const approve = async (reason, stateVersion) => {
    try {
      await api(`${root}/approve`, { reason, stateVersion });
      message("Asset approval sent.");
      await saved();
    } catch (error) {
      message(error.message, true);
      if (error.status === 409) await renderDetail(true).catch(() => {});
    }
  };
  const content = workspaceContent({ step, current, summary, evidence, session, api, saved, approve, act });
  const heading = step && stepHeading(step, steps.indexOf(step), steps.length);
  const progress = feedback && step && el("section", undefined, "run-progress");
  if (progress) feedback.renderRunProgress(progress, summary, steps, step);
  const failure = summary.failureMessage && el("p", summary.failureMessage);
  if (failure) failure.setAttribute("role", "alert");
  const takeover = workspaceTakeoverControl(summary, async requestId => {
    try {
      await api(requestId ? `${root}/workspace-takeover-checkpoint` : `${root}/workspace-takeover`, requestId ? { requestId } : {});
      if (summary.id === selected) message(requestId ? "Verified checkpoint approved for replay." : "Quiescing the AgentRun for workspace takeover.");
    } catch (error) {
      if (summary.id === selected) message(error.message, true);
    }
  }, async (action, requestId) => {
    try {
      await api(`${root}/workspace-editor-${action}`, { requestId });
      if (summary.id === selected) await saved();
    } catch (error) { if (summary.id === selected) message(error.message, true); }
  });
  target.replaceChildren(...[heading, failure, progress, takeover, content].filter(Boolean));
  const open = new Set([...inspector.querySelectorAll("details[open]")].map(item => item.className));
  inspector.replaceChildren(...workspaceInspector(summary, evidence, step, session, act, open));
}
async function renderDetail(force) {
  if (!selected) return;
  const seq = ++detailSequence;
  const id = selected;
  const root = `/api/runs/${encodeURIComponent(id)}`;
  const summary = await api(`${root}/summary`);
  if (seq !== detailSequence) return;
  const data = force || activeSummary?.id !== id || activeSummary.stateVersion !== summary.stateVersion ? await api(root) : evidence;
  if (seq !== detailSequence) return;
  activeSummary = summary;
  evidence = data;
  const expanded = telemetry.querySelector("details")?.open;
  telemetryToggle.textContent = `${summary.runStatus.replace(/[-_]/g, " ")} · Telemetry`;
  if (!telemetry.contains(doc.activeElement) || force)
    telemetry.replaceChildren(telemetryHeader(summary.telemetry, summary.runStatus, data.turns, expanded, summary.egressIsolation));
  renderStep(force);
}
function setRunRoute(id) {
  selectedStep = null;
  const url = new globalThis.URL(globalThis.location.href);
  url.searchParams.set("run", id);
  url.searchParams.delete("step");
  url.hash = "";
  globalThis.history.replaceState(null, "", url);
}

async function choose(id, route) {
  if (!id) return;
  selected = id;
  const run = runs.find(row => row.id === id);
  if (projectPicker.value && run?.project !== projectPicker.value) projectPicker.value = "";
  if (route) selectedStep = route.step;
  else setRunRoute(id);
  renderList();
  try { await renderDetail(true); } catch (error) { message(error.message, true); }
}

globalThis.addEventListener("hashchange", () => {
  const route = stepRoute(globalThis.location.hash);
  const query = new globalThis.URL(globalThis.location.href).searchParams;
  const id = route?.run ?? query.get("run") ?? selected;
  if (id !== selected) return void choose(id, route);
  selectedStep = route?.step ?? query.get("step");
  renderStep(true);
  target.querySelector(".step-header h2")?.focus();
});

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const next = await api("/api/runs");
    if (JSON.stringify(runs) !== JSON.stringify(next)) {
      runs = next;
      renderList();
    }
    if (!selected && runs.length) await choose(runs[0].id);
    else await renderDetail(false);
    if (!runs.length) message("No runs have been recorded yet.");
  } catch (error) { message(error.message, true); }
  finally { busy = false; }
}

filter.addEventListener("input", renderList);
runPicker.addEventListener("change", () => void choose(runPicker.value));
projectPicker.addEventListener("change", () => {
  const first = runs.find(run => run.project === projectPicker.value);
  if (first && !runs.some(run => run.id === selected && run.project === first.project)) void choose(first.id);
  else renderList();
});
roadmapToggle.addEventListener("click", () => {
  const open = roadmapToggle.getAttribute("aria-expanded") !== "true";
  roadmapToggle.setAttribute("aria-expanded", String(open));
  doc.querySelector("#workspace-navigation").classList.toggle("sidebar-expanded", open);
});
doc.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  if (telemetry.parentElement.open) {
    telemetry.parentElement.open = false;
    telemetryToggle.focus();
  } else if (roadmapToggle.getAttribute("aria-expanded") === "true") {
    roadmapToggle.click();
    roadmapToggle.focus();
  }
});
async function connect() {
  session = await api("/api/session");
  const login = doc.querySelector("#login-status");
  if (!session.user) {
    login.textContent = session.mode === "oidc" ? (initial.has("signin") ? "Sign-in could not be completed. Please try again." :
      "Use your organization account to open the transformation workspace.") : "Access this workspace through the configured gateway.";
    if (session.mode === "oidc") {
      const signIn = doc.querySelector("#sign-in");
      signIn.textContent = session.signInLabel;
      signIn.href = `/api/auth/login?next=${encodeURIComponent(initial.has("signin") ? "/" : globalThis.location.pathname + globalThis.location.search)}`;
      signIn.hidden = false;
    }
    return;
  }
  doc.querySelector("#session-badge").textContent = `${session.user.name} · ${session.user.role} · ${session.mode === "oidc" ? "SSO" : session.mode}`;
  const logout = doc.querySelector("#sign-out");
  logout.hidden = session.mode !== "oidc";
  logout.addEventListener("click", async () => {
    try {
      const response = await globalThis.fetch("/auth/logout", { method: "POST", headers: { "X-TF4-Console": "1" } });
      if (!response.ok) throw new Error("Sign-out failed.");
      globalThis.location.replace("/");
    } catch (error) { message(error.message, true); }
  });
  doc.querySelector("#login").hidden = true;
  doc.querySelector("#workspace").hidden = false;
  if (session.user.role === "admin") setupReadiness(doc, api, () => projectPicker.value);
  launcher({ api, session, async started(id, error) {
    if (error) return message(error.message, true);
    message("Run started.");
    await choose(id);
    await refresh();
  } });
  message("");
  await refresh();
  globalThis.setInterval(refresh, 15_000);
}
try { await connect(); }
catch (error) {
  doc.querySelector("#login-status").textContent = error.message;
  message(error.message, true);
}
