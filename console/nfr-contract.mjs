// Implements nfr contract.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { blockCard } from "./block-card.mjs";
import { operatorDecisionsPanel } from "./operator-decisions.mjs";

const modes = { provide: "Provide Exact Specification", "twin-mock": "Use Container Twin / Mock", assume: "Assume Standard Default" };
const noContract = "No NFR contract was recorded for this run.";

/** Returns nfr Mode Presentation. */
export function nfrModePresentation(row, mode, enabled, configured) {
  const mock = enabled && mode === "twin-mock" && Boolean(row.twinModule);
  const assumed = enabled && mode === "assume";
  const module = mock ? row.twinModule : assumed ? row.assumedTwinModule : undefined;
  const warning = assumed && !row.twinModule ? "No twin module is defined. This requirement is assumed, not mocked." :
    module && configured && !configured.includes(module) ? "Twin not configured for this Console." : undefined;
  return { mock, assumed, warning };
}

/** Returns nfr Contract Panel. */
export function nfrContractPanel(summary, session, api, saved) {
  const section = el("section");
  if (!summary.nfrContractAvailable) {
    section.append(el("p", noContract, "muted"));
    return section;
  }
  const status = el("p", "Loading requirements…");
  section.append(status);
  const endpoint = `/api/runs/${encodeURIComponent(summary.id)}/nfr-contract`;
  void api(endpoint).then(view => {
    const form = el("form");
    form.id = "run-nfr-contract";
    const canSubmit = session.canApprove && summary.runStatus === "waiting_nfr_contract";
    const grid = el("div", undefined, "integration-grid");
    const fields = new Map();
    const decisions = view.review && operatorDecisionsPanel(summary, session, api, saved, view.review, view.locked || !canSubmit);
    const decisionCards = decisions ? new Map([["database", decisions.database], ["clock", decisions.schedule]]) : new Map();
    for (const row of view.schema) {
      const metadata = row.card ?? { title: row.label, subtitle: row.category, liveLabel: "Exact specification" };
      const card = blockCard(metadata);
      card.append(el("p", row.category + (row.required ? " · Required" : " · Optional"), "integration-category"));
      const canMock = Boolean(row.twinModule);
      const toggle = Object.assign(el("input"), { type: "checkbox", disabled: !canMock || !canSubmit || view.locked });
      const toggleLabel = el("label", undefined, "integration-toggle");
      toggleLabel.append(toggle, "Mock");
      const mode = el("select");
      for (const [value, text] of Object.entries(modes)) {
        if (value === "assume" && !row.defaultSpec || value === "twin-mock" && !row.twinModule) continue;
        mode.append(Object.assign(el("option", text), { value }));
      }
      const modeLabel = el("label", "Requirement mode");
      modeLabel.append(mode);
      const spec = Object.assign(el("textarea"), { maxLength: 2000, rows: 2, placeholder: "Exact requirements; never enter credentials" });
      const live = el("label", metadata.liveLabel);
      live.append(spec);
      const badge = el("p", undefined, "integration-badge");
      const detail = el("p", undefined, "integration-subtitle");
      const warning = el("p", undefined, "integration-warning");
      const enabled = Object.assign(el("input"), { type: "checkbox", checked: true, disabled: !canSubmit || view.locked });
      const enableLabel = el("label", undefined, "integration-toggle");
      enableLabel.append(enabled, "Include requirement");
      const update = () => {
        const { mock, assumed, warning: message } = nfrModePresentation(row, mode.value, enabled.checked, view.configured);
        toggle.checked = mock;
        live.hidden = !enabled.checked || mode.value !== "provide";
        if (additional) additional.hidden = live.hidden;
        spec.required = row.required && !live.hidden;
        modeLabel.hidden = !enabled.checked || mode.options.length < 2;
        badge.hidden = !mock && !assumed;
        badge.textContent = assumed ?
          (metadata.mockLabel?.startsWith("Assumed:") ? metadata.mockLabel : "Assumed: " + row.defaultSpec) :
          (row.twinModule === "minio-s3" ? "Local S3 filesystem mock" : metadata.mockLabel ?? row.twinModule);
        warning.hidden = !message;
        warning.textContent = message ?? "";
        detail.textContent = [assumed ? row.defaultSpec : "",
          row.banLegacyLibs.length ? `Banned libraries: ${row.banLegacyLibs.join(", ")}` : ""].filter(Boolean).join(" — ");
      };
      const rule = view.rules?.find(item => item.id === row.id);
      const additional = decisionCards.get(metadata.icon);
      if (additional) {
        decisionCards.delete(metadata.icon);
        additional.classList.remove("integration-card");
        additional.querySelector("header")?.remove();
      }
      enabled.checked = !view.locked || Boolean(rule);
      mode.value = rule?.mode ?? (session.mode === "local" && row.twinModule ? "twin-mock" : row.defaultMode);
      if (rule?.mode === "provide") spec.value = rule.spec;
      mode.disabled = spec.disabled = !canSubmit || view.locked;
      for (const control of [toggle, mode, spec, enabled]) control.setAttribute("form", form.id);
      toggle.addEventListener("change", () => {
        mode.value = toggle.checked ? "twin-mock" : "provide";
        update();
      });
      for (const control of [mode, enabled]) control.addEventListener("change", update);
      update();
      if (!row.required) card.append(enableLabel);
      if (canMock) card.append(toggleLabel);
      card.append(modeLabel, badge, live, warning, detail);
      if (additional) card.append(additional);
      grid.append(card);
      fields.set(row.id, { enabled, mode, spec });
    }
    const notice = el("output");
    notice.setAttribute("aria-live", "polite");
    if (decisions) grid.append(...decisionCards.values(), decisions.inventory);
    const button = Object.assign(el("button", view.locked ? "Resend locked contract" : "Lock Contract & Continue to Legacy Sign-In"), {
      type: "submit", disabled: !canSubmit,
    });
    button.setAttribute("form", form.id);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      try {
        const choices = [...fields].flatMap(([id, { enabled, mode, spec }]) => !enabled.checked ? [] :
          [{ id, mode: mode.value, ...(mode.value === "provide" && { spec: spec.value }) }]);
        await api(endpoint, { stateVersion: summary.stateVersion, choices, ...(decisions && { decisions: decisions.collect() }) });
        notice.textContent = "Contract locked.";
        await saved();
      } catch (error) {
        notice.textContent = error.message;
        button.disabled = false;
      }
    });
    const footer = el("footer", undefined, "nfr-footer");
    if (view.revision) {
      const { change, operator, delegatedBy, parentSha256 } = view.revision;
      footer.append(el("p", `Revision recorded: ${change.nfr} → ${change.twinModule} · ${operator} on behalf of ${delegatedBy}`),
        el("p", `Parent contract: ${parentSha256}`));
    }
    if (summary.runStatus === "waiting_nfr_contract") footer.append(button, notice);
    else footer.append(el("p", view.locked ? "Contract locked for this run." : "Contract is not open for approval.", "muted"));
    status.replaceWith(form, ...(decisions ? [decisions.section] : []), grid, footer);
  }).catch(error => {
    status.textContent = error.status === 404 ? noContract : error.message;
    if (error.status === 404) status.classList.add("muted");
  });
  return section;
}
