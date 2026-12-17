// Implements onboarding.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { legacyDecisionFields } from "./legacy-decisions.mjs";
import { zipFilenames } from "./fingerprint-zip.mjs";
import { parityThresholdFields } from "./parity-threshold.mjs";
import { playbookRevisionFields } from "./playbook-revision.mjs";

const doc = globalThis.document;
const option = (value, label, disabled = false) => Object.assign(el("option", label), { value, disabled });
const modeKeys = ["sameLookAndFeel", "salvageAndDomainGraph", "strictTwinParity"];
const formCredentialReference = value => value.startsWith("https://") ? { keyVaultSecret: value } : { secretName: value };

/** Returns launcher. */
export function launcher({ api, session, started, project: currentProject }) {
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
  const loadPlaybookRevision = playbookRevisionFields(form, api);
  const loadParityThreshold = parityThresholdFields(form, api);
  let catalog;
  let lastProject;
  let replayPreference = false;
  let fingerprint = 0;
  const creating = () => input("project").value === "__new__";
  const updatePlaybookRevision = () => {
    const project = input("project").value, id = input("playbook").value;
    const cataloged = catalog.playbooks.some(book => book.project === project && book.id === id) ? project : undefined;
    void loadPlaybookRevision(cataloged, id);
    void loadParityThreshold(cataloged);
  };
  const updateUnavailable = () => {
    unavailableSetting.hidden = creating() || !catalog.playbooks.some(book => book.id === input("playbook").value && book.allowUnavailableLegacyRuntime);
    if (unavailableSetting.hidden) input("legacyUnavailable").checked = false;
    unavailableReason.hidden = !input("legacyUnavailable").checked;
    input("legacyUnavailableReason").required = !unavailableReason.hidden;
    input("oldApplicationUrl").required = unavailableReason.hidden;
  };
  const updateLegacyAuth = project => {
    const type = creating() ? input("legacyAuth").value : project?.legacyAuth;
    const browserSession = (creating() ? input("kind").value : project?.kind) === "conversion" && !!type;
    for (const [activeForType, field, name] of [[type === "form", "#form-auth-field", "formSecretName"], [browserSession, "#sso-auth-field", "sessionReadySelector"]]) {
      const active = creating() && activeForType;
      doc.querySelector(field).hidden = !active;
      input(name).required = active;
    }
    input("authMode").disabled = browserSession;
    if (browserSession) input("authMode").value = "interactive-novnc";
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
    input("source").readOnly = false;
    if (!creating()) {
      input("source").value = project?.source ?? "";
      input("oldApplicationUrl").value = project?.oldApplicationUrl ?? project?.baseline ?? "";
      input("target").value = project?.target ?? "";
    } else if (projectChanged) {
      for (const key of ["source", "target", "oldApplicationUrl", "name", "definition"]) input(key).value = "";
      for (const key of ["primary", "secondary"]) input(key).value = catalog.models[key];
      for (const key of modeKeys) input(key).checked = true;
    }
    input("target").readOnly = false;
    input("crawlPageLimit").value = project?.launch?.operator.crawlPageLimit ?? 2000;
    const books = catalog.playbooks.filter(item => item.kind === kind && (!item.project || item.project === project?.id));
    input("playbook").replaceChildren(...books.filter(item => item.project || !books.some(other => other.project && other.id === item.id))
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
      if (input("legacyAuth").selectedOptions[0]?.disabled) input("legacyAuth").value = "";
    }
    updateLegacyAuth(project);
    if (projectChanged) {
      input("legacyUnavailable").checked = false;
      input("legacyUnavailableReason").value = "";
    }
    updateUnavailable();
    updateReplay();
    updatePlaybookRevision();
    start.disabled = !input("playbook").value || !input("agentId").value;
  };
  const show = async id => {
    open.disabled = true;
    try {
      catalog = await api("/api/onboarding");
      form.reset();
      lastProject = undefined;
      input("project").replaceChildren(...catalog.projects.map(item => option(item.id, item.name)), option("__new__", "+ Create project"));
      if (catalog.projects.some(item => item.id === id)) input("project").value = id;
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
  };
  open.addEventListener("click", () => void show(currentProject?.()));
  open.addEventListener("launch-project", event => void show(event.detail));
  doc.querySelector("#close-launcher").addEventListener("click", () => dialog.close());
  input("project").addEventListener("change", update);
  input("kind").addEventListener("change", update);
  input("playbook").addEventListener("change", () => { updateUnavailable(); updatePlaybookRevision(); });
  const recommend = async () => {
    const request = ++fingerprint;
    const output = doc.querySelector("#stack-recommendation");
    output.textContent = "";
    if (!creating()) return;
    const source = input("source").value.trim();
    const repository = /^https:\/\/github\.com\//i.test(source) ? source : undefined;
    const files = [...input("fingerprintFiles").files].slice(0, 20);
    const names = files.map(file => file.name.slice(0, 128));
    if (!repository && !names.length) return;
    try {
      const archives = await Promise.all(files.filter(file => /\.zip$/i.test(file.name)).map(zipFilenames));
      const result = await api("/api/detect-stack", { repository, files: [...names, ...archives.flat()].slice(0, 1000), uploads: names });
      if (request !== fingerprint || source !== input("source").value.trim() || !creating()) return;
      if ([...input("playbook").options].some(item => item.value === result.playbook)) {
        input("playbook").value = result.playbook;
        updateUnavailable();
        start.disabled = !input("agentId").value;
      }
      output.textContent = result.playbook ? `Recommended: ${result.playbook} · ${result.parityEngines.join(", ")}` :
        "No matching playbook detected. Choose one manually.";
    } catch { if (request === fingerprint) output.textContent = "Stack recommendation is unavailable."; }
  };
  input("source").addEventListener("change", recommend);
  input("fingerprintFiles").addEventListener("change", recommend);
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
          auth === "form" ? { type: auth, ...formCredentialReference(input("formSecretName").value) } : undefined;
        ({ id: project } = await api("/api/projects", { name: input("name").value, kind,
          definition: input("definition").value, source: input("source").value, oldApplicationUrl, target, legacyAuth,
          sessionReadySelector: operator && auth ? input("sessionReadySelector").value : undefined, launch: operator ? selection : undefined }));
        catalog.projects.push({ id: project, name: project, kind, source: input("source").value, oldApplicationUrl, target,
          legacyAuth: legacyAuth?.type, launch: operator ? selection : undefined });
        input("project").add(option(project, project));
        input("project").value = project;
        update();
        start.disabled = true;
      }
      const runOverrides = kind === "conversion" ? {
        ...(/^https?:\/\//i.test(input("source")?.value ?? "") && { sourceRepo: input("source").value.trim() }),
        ...(/^https?:\/\//i.test(input("target")?.value ?? "") && { targetRepo: input("target").value.trim() }),
        ...Object.fromEntries(["perTurnRawTokens", "perRunRawTokens", "maxConvertIterations", "maxParallelSlices"]
          .flatMap(key => Number.isFinite(input(key)?.valueAsNumber) ? [[key, input(key).valueAsNumber]] : [])),
      } : {};
      const { id } = await api("/api/runs", { project,
        oldApplicationUrl: modes.legacyRuntimeUnavailable ? undefined : oldApplicationUrl, ...selection, ...runOverrides });
      dialog.close();
      await started(id);
    } catch (error) { notice.textContent = error.message; }
    finally { start.disabled = false; }
  });
}
