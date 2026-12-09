// Implements onboarding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { legacyDecisionFields } from "./legacy-decisions.mjs";

const doc = globalThis.document;
const option = (value, label, disabled = false) => Object.assign(el("option", label), { value, disabled });
const modeKeys = ["sameLookAndFeel", "salvageAndDomainGraph", "strictTwinParity"];

/** Returns launcher. */
export function launcher({ api, session, started }) {
  const open = doc.querySelector("#open-launcher");
  const dialog = doc.querySelector("#launcher");
  const form = doc.querySelector("#launch-form");
  const input = key => form.elements.namedItem(key);
  const start = doc.querySelector("#start-run");
  const notice = doc.querySelector("#launch-notice");
  const replaySetting = doc.querySelector("#live-replay-setting");
  const replayNotice = doc.querySelector("#live-replay-notice");
  const sourceOnlySetting = doc.querySelector("#source-only-setting");
  const deferParitySetting = doc.querySelector("#defer-parity-setting");
  const unavailableSetting = doc.querySelector("#legacy-unavailable-setting");
  const unavailableReason = doc.querySelector("#legacy-unavailable-reason");
  const loadLegacyDecisions = legacyDecisionFields(form, api, session);
  let catalog;
  let lastProject;
  let replayPreference = false;
  const creating = () => input("project").value === "__new__";
  const updateUnavailable = () => {
    unavailableSetting.hidden = creating() || !catalog.playbooks.some(book => book.id === input("playbook").value && book.allowUnavailableLegacyRuntime);
    if (unavailableSetting.hidden) input("legacyUnavailable").checked = false;
    unavailableReason.hidden = !input("legacyUnavailable").checked;
    input("legacyUnavailableReason").required = !unavailableReason.hidden;
    input("oldApplicationUrl").required = unavailableReason.hidden;
  };
  const updateLegacyAuth = project => {
    const type = creating() ? input("legacyAuth").value : project?.legacyAuth;
    for (const [profile, field, name] of [["form", "#form-auth-field", "formSecretName"], ["sso", "#sso-auth-field", "sessionReadySelector"]]) {
      const active = creating() && type === profile;
      doc.querySelector(field).hidden = !active;
      input(name).required = active;
    }
    input("authMode").disabled = type === "sso";
    if (type === "sso") input("authMode").value = "interactive-novnc";
    input("oldApplicationUrl").readOnly = !creating() && Boolean(type);
  };
  const updateReplay = () => {
    deferParitySetting.hidden = sourceOnlySetting.hidden || !input("sourceOnly").checked;
    if (deferParitySetting.hidden) input("deferParity").checked = false;
    if (!sourceOnlySetting.hidden && input("sourceOnly").checked) {
      input("liveReplay").checked = false;
      input("liveReplay").disabled = true;
      replayNotice.textContent = "Live crawl, replay, and baseline parity are deferred; static and build checks still apply.";
      return;
    }
    const required = input("strictTwinParity").checked;
    input("liveReplay").checked = required || replayPreference;
    input("liveReplay").disabled = required;
    const config = catalog.liveReplay;
    replayNotice.textContent = (required ? "Required by Strict Twin Parity. " : "") +
      (config?.configured ? `Build, deployment and live replay configured${config.cluster ? " for " + config.cluster : ""}. ` +
        (config.snapshotConfigured === false ? "Corporate DB-diff routing is not configured." : "Collectors run after approvals and isolated candidate deployment pass.") :
        `Verifier configuration incomplete: ${config?.missing.join(", ") ?? "unavailable"}. Live replay remains blocked until configured.`);
  };
  open.disabled = !session.canLaunch;
  if (open.disabled) open.title = "Only operators, approvers, and administrators can launch runs.";
  const update = () => {
    const previous = input("playbook").value;
    const project = catalog.projects.find(item => item.id === input("project").value);
    const projectChanged = lastProject !== input("project").value;
    lastProject = input("project").value;
    if (projectChanged) void loadLegacyDecisions(project?.legacyInventory ? project.id : undefined);
    const kind = project?.kind ?? input("kind").value;
    sourceOnlySetting.hidden = kind !== "conversion" || !project?.sourceOnly;
    if (projectChanged) input("sourceOnly").checked = false;
    replaySetting.hidden = kind !== "conversion" || !catalog.liveReplay;
    if (projectChanged) replayPreference = project?.launch?.modes.liveReplay === true;
    doc.querySelector("#new-project-fields").hidden = !creating();
    doc.querySelector("#operator-settings").hidden = kind !== "conversion";
    for (const key of ["source", "name", "definition"]) input(key).required = creating();
    input("source").readOnly = !creating();
    if (!creating()) {
      input("source").value = project?.source ?? "";
      input("oldApplicationUrl").value = project?.oldApplicationUrl ?? project?.baseline ?? "";
      input("target").value = project?.target ?? "";
    } else if (projectChanged) {
      for (const key of ["source", "target", "oldApplicationUrl", "name", "definition"]) input(key).value = "";
      for (const key of ["primary", "secondary"]) input(key).value = catalog.models[key];
      for (const key of modeKeys) input(key).checked = true;
    }
    input("target").readOnly = !creating();
    input("crawlPageLimit").value = project?.launch?.operator.crawlPageLimit ?? 2000;
    input("playbook").replaceChildren(...catalog.playbooks.filter(item => item.kind === kind)
      .map(item => option(item.id, item.title)));
    if ([...input("playbook").options].some(item => item.value === previous)) input("playbook").value = previous;
    if (project?.launch) {
      const saved = project.launch;
      for (const key of ["playbook", "primary", "secondary", "agentId"]) input(key).value = saved[key];
      for (const [key, value] of Object.entries(saved.operator)) input(key).value = value;
      for (const key of modeKeys) input(key).checked = saved.modes[key];
    } else for (const key of ["authMode", "sessionTimeoutPattern", "keepaliveMinutes", "computeProfile", "embeddingModel"]) {
      input(key).value = { authMode: "none", sessionTimeoutPattern: "", keepaliveMinutes: 4, computeProfile: "dev-local", embeddingModel: "text-embedding-3-large" }[key];
    }
    if (creating()) {
      input("legacyAuth").options[1].disabled = kind !== "conversion";
      input("legacyAuth").options[2].disabled = kind !== "twin";
      if (input("legacyAuth").selectedOptions[0]?.disabled) input("legacyAuth").value = "";
    }
    updateLegacyAuth(project);
    if (projectChanged) {
      input("legacyUnavailable").checked = false;
      input("legacyUnavailableReason").value = "";
    }
    updateUnavailable();
    updateReplay();
    start.disabled = !input("playbook").value || !input("agentId").value;
  };
  open.addEventListener("click", async () => {
    open.disabled = true;
    try {
      catalog = await api("/api/onboarding");
      form.reset();
      lastProject = undefined;
      input("project").replaceChildren(...catalog.projects.map(item => option(item.id, item.name)), option("__new__", "+ Create project"));
      input("agentId").replaceChildren(...catalog.agents.map(agent =>
        option(agent.id, `${{ codex: "Codex CLI (kind/Crossplane)", devin: "Devin Cloud (ACP)", "claude-code": "Claude Code" }[agent.runtime] ?? agent.label}${
          agent.enabled ? "" : ` — ${agent.disabledReason ?? (agent.runtime === "codex" ? "unavailable" : "not implemented")}`}`, !agent.enabled)));
      input("agentId").value = catalog.agents.find(agent => agent.enabled)?.id ?? "";
      for (const key of ["primary", "secondary"]) {
        input(key).replaceChildren(...Object.values(catalog.models).map(model => option(model, model)));
        input(key).value = catalog.models[key];
      }
      input("computeProfile").replaceChildren(...catalog.computeProfiles.map(profile => option(profile.id, profile.id, !profile.enabled)));
      doc.querySelector("#compute-notice").textContent = catalog.computeProfiles.find(profile => !profile.enabled)?.reason ?? "";
      notice.textContent = "";
      update();
      dialog.showModal();
    } catch (error) { started(undefined, error); }
    finally { open.disabled = false; }
  });
  doc.querySelector("#close-launcher").addEventListener("click", () => dialog.close());
  input("project").addEventListener("change", update);
  input("kind").addEventListener("change", update);
  input("playbook").addEventListener("change", updateUnavailable);
  input("legacyUnavailable").addEventListener("change", updateUnavailable);
  input("legacyAuth").addEventListener("change", () => {
    if (input("legacyAuth").value !== "sso") input("authMode").value = "none";
    updateLegacyAuth();
  });
  input("strictTwinParity").addEventListener("change", updateReplay);
  input("sourceOnly").addEventListener("change", updateReplay);
  input("liveReplay").addEventListener("change", () => { replayPreference = input("liveReplay").checked; });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    start.disabled = true;
    notice.textContent = "";
    try {
      let project = input("project").value;
      const oldApplicationUrl = input("oldApplicationUrl").value;
      const playbook = input("playbook").value;
      const kind = catalog.projects.find(item => item.id === project)?.kind ?? input("kind").value;
      const modes = Object.fromEntries(modeKeys.map(key => [key, input(key).checked]));
      if (!unavailableReason.hidden) modes.legacyRuntimeUnavailable = input("legacyUnavailableReason").value.trim();
      if (!sourceOnlySetting.hidden && input("sourceOnly").checked) modes.sourceOnly = true;
      if (!deferParitySetting.hidden && input("deferParity").checked) modes.deferParity = true;
      if (!replaySetting.hidden) modes.liveReplay = input("liveReplay").checked;
      const operator = kind === "conversion" ? Object.fromEntries(["authMode", "sessionTimeoutPattern", "computeProfile", "embeddingModel", "keepaliveMinutes", "crawlPageLimit"]
        .map(key => [key, input(key).type === "number" ? input(key).valueAsNumber : input(key).value])) : undefined;
      const selection = { playbook, agentId: input("agentId").value, primary: input("primary").value, secondary: input("secondary").value, modes, operator };
      if (creating()) {
        const target = operator ? input("target").value || undefined : undefined;
        const auth = input("legacyAuth").value;
        const legacyAuth = auth === "sso" ? { type: auth } :
          auth === "form" ? { type: auth, secretName: input("formSecretName").value } : undefined;
        ({ id: project } = await api("/api/projects", { name: input("name").value, kind,
          definition: input("definition").value, source: input("source").value, oldApplicationUrl, target, legacyAuth,
          sessionReadySelector: auth === "sso" ? input("sessionReadySelector").value : undefined, launch: operator ? selection : undefined }));
        catalog.projects.push({ id: project, name: project, kind, source: input("source").value, oldApplicationUrl, target,
          legacyAuth: legacyAuth?.type, launch: operator ? selection : undefined });
        input("project").add(option(project, project));
        input("project").value = project;
        update();
        start.disabled = true;
      }
      const { id } = await api("/api/runs", { project,
        oldApplicationUrl: modes.legacyRuntimeUnavailable ? undefined : oldApplicationUrl, ...selection });
      dialog.close();
      await started(id);
    } catch (error) { notice.textContent = error.message; }
    finally { start.disabled = false; }
  });
}
