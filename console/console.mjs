// Implements console.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { applyBranding } from "./branding.mjs";
import { launcher } from "./onboarding.mjs";
import { portfolioView, projectProgress, runOptions } from "./portfolio.mjs";
import { projectOverview, resultsRoute, reviewRoute, telemetryPills } from "./project-status.mjs";
import { setupHeader } from "./console-header.mjs";
import { setupCapacity } from "./capacity.mjs";
import { runUpdates } from "./run-updates.mjs";
import { telemetryHeader } from "./operator.mjs";
import { setupReadiness } from "./readiness.mjs";
import { architectureViews, currentWorkspaceStep, findWorkspaceStep, operatorReviewStep, stepHeading, stepRoute, stepSubsteps, workspaceRail, workspaceSteps } from "./workspace-steps.mjs";
import { architectureResults, workspaceContent, workspaceInspector, workspaceTakeoverControl } from "./workspace-view.mjs";
import { signInVerified, updateSignInVerdict } from "./vnc.mjs";
const doc = globalThis.document;
const notice = doc.querySelector("#notice");
const target = doc.querySelector("#detail");
const inspector = doc.querySelector("#run-inspector");
const rail = doc.querySelector("#step-rail");
const telemetry = doc.querySelector("#telemetry-content");
const runPicker = doc.querySelector("#active-run");
const notificationsMenu = doc.querySelector("#notifications-menu");
const initial = new globalThis.URL(globalThis.location.href).searchParams;
const initialRoute = stepRoute(globalThis.location.hash);
let selected = initialRoute?.run ?? initial.get("run"), selectedStep = initialRoute?.step ?? initial.get("step");
let runs = [];
let projects = [], project = initial.get("project") ?? "";
let activeSummary;
let evidence, session;
const feedback = await import("./run-feedback.mjs").catch(() => undefined);
const notices = feedback?.noticeHistory();
let lastPanel = "", lastRail = "";
let busy = false, refreshPending = false, watchRun;
let detailSequence = 0;
const portfolio = doc.querySelector("#portfolio");
const launchProject = id => doc.querySelector("#open-launcher").dispatchEvent(new globalThis.CustomEvent("launch-project", { detail: id }));
const drawPortfolio = portfolioView(portfolio, () => ({ projects, runs, canLaunch: session?.canLaunch }), launchProject,
  run => api(`/api/runs/${encodeURIComponent(run.id)}/summary`).then(projectProgress).catch(() => undefined));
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
  runOptions({ runs, project, selected, runPicker });
  portfolio.hidden = Boolean(project || selected);
  if (!selected || activeSummary?.id !== selected) projectOverview(doc, { project: projects.find(row => row.id === project), selected, session });
  if (!portfolio.hidden) drawPortfolio();
}
function renderStep(force) {
  if (!activeSummary || !evidence) return;
  const summary = activeSummary;
  const steps = workspaceSteps(summary, evidence), architecture = architectureViews(evidence.architecture);
  const current = currentWorkspaceStep(steps, summary), reviewStep = operatorReviewStep(steps, current);
  const reviewing = selectedStep === reviewRoute && summary.runStatus === "waiting_operator_decisions";
  const results = selectedStep === resultsRoute;
  const step = results ? undefined : findWorkspaceStep([...steps, ...architecture], reviewing ? reviewStep : selectedStep) ?? current;
  projectOverview(doc, { project: projects.find(row => row.id === project), selected, session, summary, steps, step, current,
    notice: feedback?.runNotice(summary, current?.id, reviewStep), reviewStep, reviewing, results });
  if (feedback) {
    notices.record(summary.id, feedback.runNotice(summary, current?.id, reviewStep));
    feedback.renderNotifications(notificationsMenu, notices, summary.id);
  }
  const percentage = step && feedback?.stepPercentage(summary.progress, step);
  const existingProgress = target.querySelector(".step-ring");
  if (existingProgress && step?.id === target.dataset.step && target.dataset.run === summary.id) feedback?.renderStepProgress(existingProgress, percentage);
  const railKey = JSON.stringify([steps, step?.id, summary.id]);
  if (railKey !== lastRail) {
    const submenuOpen = lastRail && rail.querySelector('[aria-current="step"]')?.dataset.step === step?.id
      ? rail.querySelector(".sidebar-substeps")?.open : undefined;
    lastRail = railKey;
    const chooseStep = hash => { if (hash !== globalThis.location.hash) globalThis.location.hash = hash; };
    const entries = workspaceRail(summary.id, steps, step?.id, chooseStep);
    rail.replaceChildren(...(entries.length ? entries : [el("p", "No step metadata recorded for this workflow.")]));
    const submenu = rail.querySelector(".sidebar-substeps");
    if (submenu && submenuOpen !== undefined) submenu.open = submenuOpen;
  }
  const nfrAvailable = step?.id === "nfr" ? String(Boolean(summary.nfrContractAvailable)) : "";
  const actionGate = step?.phase === "action" ? summary.runStatus : "";
  const key = JSON.stringify([summary.id, summary.stateVersion, summary.availableActions, summary.workspaceTakeoverAvailable, nfrAvailable,
    summary.workspaceTakeoverWarning, summary.workspaceTakeoverDenial, summary.workspaceEditor, summary.vncAvailable,
    summary.vncRecovering, Boolean(summary.legacySignIn?.probe), summary.parityEngines, summary.failureMessage, evidence.architecture,
    evidence.architectureReports, step, actionGate, reviewing, results]);
  updateSignInVerdict(target.dataset.run === summary.id && target.querySelector(".signin-verdict"), summary.legacySignIn,
    signInVerified(summary));
  if (!force && (key === lastPanel || (!summary.failureMessage && step?.id !== "auth" && summary.runStatus !== "ready" && summary.id === target.dataset.run &&
    step?.id === target.dataset.step && target.dataset.actionGate === actionGate &&
    target.dataset.nfrAvailable === nfrAvailable && target.dataset.workspaceEditor === (summary.workspaceEditor?.state ?? "") &&
    target.dataset.vncRecovering === String(Boolean(summary.vncRecovering)) && (target.contains(doc.activeElement) || target.querySelector("details[open]") ||
      inspector.contains(doc.activeElement) || inspector.querySelector(".vnc-panel[open]"))))) return;
  target.dataset.run = summary.id;
  target.dataset.step = step?.id ?? "";
  target.dataset.actionGate = actionGate;
  target.dataset.nfrAvailable = nfrAvailable;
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
        `${{ retry: "Retry", "retry-failed-step": "Retry from failed step", promote: "Promotion", resume: "Resume",
          "source-only": "Source-only conversion" }[action]} queued for ${id}.`);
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
  const content = results ? architectureResults(evidence) :
    workspaceContent({ step, current, reviewStep, summary, evidence, session, api, saved, approve, act, reviewing });
  if (content && step?.phase === "action") Object.assign(content, { id: "step-action", tabIndex: -1 });
  const ring = !reviewing && step && feedback && el("div", undefined, "step-ring");
  if (ring) feedback.renderStepProgress(ring, percentage);
  const heading = !reviewing && step && stepHeading(step, steps.indexOf(step), steps.length, ring);
  const substeps = !reviewing && step && stepSubsteps(summary.id, step);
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
  target.replaceChildren(...[heading, failure, substeps, takeover, content].filter(Boolean));
  const open = new Set([...inspector.querySelectorAll("details[open]")].map(item => item.className));
  if (results) open.add("run-evidence");
  inspector.replaceChildren(...(reviewing ? [] : workspaceInspector(summary, evidence, step, session, act, open)));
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
  watchRun?.(summary.transitionVersion ? id : null);
  evidence = data;
  const expanded = telemetry.querySelector("details")?.open;
  if (!telemetry.contains(doc.activeElement) || force)
    telemetry.replaceChildren(telemetryHeader(summary.telemetry, summary.runStatus, data.turns, expanded, summary.egressIsolation));
  telemetryPills(doc.querySelector("#telemetry-pills"), summary);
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
  watchRun?.(null);
  const run = runs.find(row => row.id === id);
  project = run?.project ?? project;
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
  (target.querySelector(".step-header h2") ?? doc.querySelector("#run-title")).focus();
});
async function refresh() {
  if (busy) { refreshPending = true; return; }
  busy = true;
  try {
    const next = await api("/api/runs");
    if (JSON.stringify(runs) !== JSON.stringify(next)) {
      runs = next;
      project ||= runs.find(row => row.id === selected)?.project ?? "";
      renderList();
    } else if (!portfolio.hidden) drawPortfolio.refreshProgress();
    const latest = project && runs.find(row => row.project === project);
    if (!selected && latest) await choose(latest.id);
    else await renderDetail(false);
    if (!selected && project) message("No runs have been recorded for this project.");
  } catch (error) { message(error.message, true); }
  finally { busy = false; if (refreshPending) { refreshPending = false; void refresh(); } }
}

runPicker.addEventListener("change", () => void choose(runPicker.value));
doc.querySelector("#new-project-run").addEventListener("click", () => launchProject(project));
async function connect() {
  [session] = await Promise.all([api("/api/session"), applyBranding(api)]);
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
  setupHeader(doc, session, message);
  setupCapacity(doc, api);
  telemetryPills(doc.querySelector("#telemetry-pills"), {});
  feedback?.renderNotifications(notificationsMenu, notices);
  doc.querySelector("#login").hidden = true;
  doc.querySelector("#workspace").hidden = false;
  if (session.user.role === "admin") setupReadiness(doc, api, () => project);
  launcher({ api, session, project: () => project, async started(id, error) {
    if (error) return message(error.message, true);
    message("Run started.");
    projects = await api("/api/projects");
    await choose(id);
    await refresh();
  } });
  projects = await api("/api/projects");
  if (!projects.some(item => item.id === project)) project = "";
  renderList();
  message("");
  watchRun = runUpdates(refresh);
  await refresh();
}
try { await connect(); }
catch (error) {
  doc.querySelector("#login-status").textContent = error.message;
  message(error.message, true);
}
