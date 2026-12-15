// Implements replay review.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

const pick = anchors => anchors.find(anchor => anchor !== "#main-navbar") ?? anchors[0] ?? "body";
const uniqueChoices = rows => {
  const seen = new Set();
  return rows.filter(row => {
    const key = `${row.actionId}\t${row.screenId}\t${row.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

function crawlForm({ draft, receipt }, summary, session, endpoint, api, saved) {
  const form = el("form"), fields = [];
  const locked = new Set(receipt?.approved.map(row => row.path) ?? []);
  form.append(el("p", "Tick only GET requests you have verified are read-only. Unchecked URLs will not be requested."));
  for (const action of draft.actions) {
    const group = el("fieldset");
    group.append(el("legend", action.strutsPath ?? action.id));
    if (!action.proposedDiscoveryPaths.length) group.append(el("p", "No unambiguous URL proposed."));
    for (const path of action.proposedDiscoveryPaths) {
      const input = Object.assign(el("input"), { type: "checkbox", checked: receipt ? locked.has(path) : true, disabled: !session.canApprove || Boolean(receipt) });
      const label = el("label");
      label.append(input, el("code", `GET ${path}`));
      group.append(label);
      fields.push({ input, path, actionId: action.id });
    }
    form.append(group);
  }
  const button = Object.assign(el("button", receipt ? "Resend approved allowlist" : "Lock read-only crawl allowlist"), {
    type: "submit", disabled: !session.canApprove,
  });
  const notice = el("output");
  notice.setAttribute("aria-live", "polite");
  const footer = el("footer", undefined, "step-footer");
  footer.append(button, notice);
  form.append(footer);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    try {
      const approved = fields.flatMap(({ input, path, actionId }) => input.checked ? [{ path, actionId }] : []);
      await api(endpoint, { stateVersion: summary.stateVersion, draftSha256: draft.sha256, approved });
      await saved();
    } catch (error) {
      notice.textContent = error.message;
      button.disabled = false;
    }
  });
  return form;
}

function actionFields(form, actions, proposals, receipt, editable) {
  const group = el("details");
  group.append(el("summary", "Action outcomes — review separately from screens"),
    el("p", "Compare the rendered forward, displayed data, messages and error codes. Select only equivalent read-only flows."));
  form.append(group);
  const byAction = new Map();
  for (const row of proposals) {
    const rows = byAction.get(row.actionId) ?? [];
    rows.push(row);
    byAction.set(row.actionId, rows);
  }
  return actions.flatMap(action => {
    const choices = uniqueChoices(byAction.get(action.id) ?? []);
    const field = el("fieldset");
    field.append(el("legend", `${action.strutsPath ?? action.id} → ${action.targetApiRoute}`));
    group.append(field);
    if (!choices.length) {
      field.append(el("p", "No cited rendered outcome — blocking"));
      return [];
    }
    const legacy = el("select");
    legacy.append(Object.assign(el("option", "Unmatched — blocking"), { value: "" }));
    const options = choices.flatMap(row => row.anchors.map(legacyAnchor => ({ ...row, legacyAnchor })));
    for (const [index, row] of options.entries()) {
      const screen = row.screenId.slice(7, 15);
      legacy.append(Object.assign(el("option", `GET ${row.path} → screen ${screen} ${row.legacyAnchor}`), { value: String(index) }));
    }
    const prior = receipt?.actionMappings.find(row => row.actionId === action.id);
    const defaultIndex = options.findIndex(row => row.legacyAnchor !== "#main-navbar");
    const index = prior ? options.findIndex(row => row.path === prior.legacyPath &&
      row.screenId === prior.screenId && row.legacyAnchor === prior.legacyAnchor) : (defaultIndex >= 0 ? defaultIndex : 0);
    legacy.value = index < 0 ? "" : String(index);
    legacy.disabled = !editable;
    const legacyLabel = el("label", "Cited legacy GET and forward anchor");
    legacyLabel.append(legacy);
    field.append(legacyLabel);
    const selected = index >= 0 ? options[index] : undefined;
    const defaults = selected ? {
      targetPath: selected.path, targetAnchor: selected.legacyAnchor, legacyMessages: ".alert", targetMessages: ".alert",
    } : {};
    const inputs = Object.entries({
      targetPath: "Candidate UI entry route", targetAnchor: "Candidate forward / displayed data selector",
      legacyMessages: "Legacy message and error code selector", targetMessages: "Candidate message and error code selector",
    }).map(([key, text]) => {
      const input = Object.assign(el("input"), { type: "text", maxLength: key === "targetPath" ? 400 : 120,
        disabled: !editable, value: prior ? prior[key] ?? "" : defaults[key] ?? "" });
      const label = el("label", text);
      label.append(input);
      field.append(label);
      return [key, input];
    });
    legacy.addEventListener("change", () => {
      const row = legacy.value !== "" && options[Number(legacy.value)];
      if (!row) return;
      for (const [key, input] of inputs) {
        if (key === "targetPath") input.value = row.path;
        else if (key === "targetAnchor") input.value = row.legacyAnchor;
        else if (!input.value.trim()) input.value = ".alert";
      }
    });
    return [() => {
      const row = legacy.value !== "" && options[Number(legacy.value)];
      if (!row || inputs.some(([, input]) => !input.value.trim())) return [];
      return [{ actionId: row.actionId, screenId: row.screenId, legacyPath: row.path, legacyAnchor: row.legacyAnchor,
        ...Object.fromEntries(inputs.map(([key, input]) => [key, input.value.trim()])) }];
    }];
  });
}

/** Returns replay Review Panel. */
export function replayReviewPanel(summary, session, api, saved) {
  const section = el("section");
  section.append(el("p", "Loading legacy review…"));
  const endpoint = `/api/runs/${encodeURIComponent(summary.id)}/replay-manifest`;
  void api(endpoint).then(({ draft, discovery, receipt, phase, actionProposals }) => {
    if (phase === "allowlist") {
      section.lastChild.replaceWith(crawlForm({ draft, receipt }, summary, session, endpoint, api, saved));
      return;
    }
    const form = el("form");
    const editable = Boolean(session.canApprove && !receipt);
    const fields = [];
    form.append(el("p", "Use only sanitized test values. Do not enter credentials or personal data. Locking this manifest does not authorize mutations."));
    const actions = actionFields(form, draft.actions, actionProposals ?? [], receipt, editable);
    const mutationLabel = el("label", "Reviewed mutation definitions (JSON; actionIds come from the draft)");
    const mutations = Object.assign(el("textarea"), { rows: 6, disabled: !editable,
      value: JSON.stringify(receipt?.mutations ?? [], null, 2) });
    const mutationHelp = el("details");
    mutationHelp.append(el("summary", "Mutation definition format"),
      el("pre", JSON.stringify({ actionId: "action:<inventory-id>", legacy: {
        method: "POST", path: "/app/action.do", encoding: "form", fields: { id: 7 },
      }, target: { method: "POST", path: "/api/actions/<frozen-route>", encoding: "json", fields: { id: 7 } },
      snapshot: { legacy: { schema: "public", table: "old_item" }, target: { schema: "public", table: "item" },
        keys: [{ legacy: "item_id", target: "id", value: 7 }], columns: [{ legacy: "status", target: "status" }] },
      }, null, 2)));
    mutationLabel.append(mutations);
    form.append(mutationLabel, mutationHelp);
    for (const screen of draft.screens) {
      const choices = uniqueChoices(discovery.candidates.filter(item => item.screenId === screen.id));
      const group = el("fieldset");
      group.append(el("legend", screen.source[0]?.path ?? screen.id));
      form.append(group);
      if (!choices.length) {
        group.append(el("p", "Unmatched — blocking"));
        continue;
      }
      const legacy = el("select");
      legacy.append(Object.assign(el("option", "Unmatched — blocking"), { value: "" }));
      for (const [index, row] of choices.entries()) legacy.append(Object.assign(el("option", row.path), { value: String(index) }));
      const target = Object.assign(el("input"), { type: "text", maxLength: 400, placeholder: "/candidate/route" });
      const selector = Object.assign(el("input"), { type: "text", maxLength: 120, placeholder: "CSS selector" });
      const prior = receipt?.screenMappings.find(row => row.screenId === screen.id);
      const index = prior ? choices.findIndex(row => row.actionId === prior.actionId && row.path === prior.legacyPath) : 0;
      legacy.value = index >= 0 ? String(index) : "";
      target.value = prior ? prior.targetPath ?? "" : (index >= 0 ? choices[index].path : "");
      selector.value = prior ? prior.selector ?? "" : (index >= 0 ? pick(choices[index].anchors) : "");
      legacy.addEventListener("change", () => {
        const row = legacy.value !== "" && choices[Number(legacy.value)];
        if (!row) return;
        target.value = row.path;
        selector.value = pick(row.anchors);
      });
      legacy.disabled = target.disabled = selector.disabled = !editable;
      for (const [text, input] of [["Legacy route", legacy], ["Target route", target], ["DOM selector", selector]]) {
        const label = el("label", text);
        label.append(input);
        group.append(label);
      }
      fields.push({ choices, legacy, target, selector });
    }
    const notice = el("output", receipt ? `Locked SHA-256: ${receipt.sha256}. Unmatched: ${receipt.blocking.length}.` : "");
    notice.setAttribute("aria-live", "polite");
    const button = Object.assign(el("button", receipt ? "Resend locked manifest" : "Lock replay manifest"), {
      type: "submit", disabled: !session.canApprove,
    });
    const footer = el("footer", undefined, "step-footer");
    footer.append(button, notice);
    form.append(footer);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      try {
        const screenMappings = receipt?.screenMappings ?? fields.flatMap(({ choices, legacy, target, selector }) => {
          const row = legacy.value !== "" && choices[Number(legacy.value)];
          if (!row || !target.value.trim() || !selector.value.trim()) return [];
          return [{ actionId: row.actionId, screenId: row.screenId, legacyPath: row.path, targetPath: target.value.trim(), selector: selector.value.trim() }];
        });
        const actionMappings = receipt ? receipt.actionMappings.map(({ kind: _kind, targetApiRoute: _route, ...row }) => row) :
          actions.flatMap(action => action());
        await api(endpoint, { stateVersion: summary.stateVersion, draftSha256: draft.sha256, discoverySha256: discovery.sha256,
          screenMappings, actionMappings, mutations: receipt?.mutations ?? JSON.parse(mutations.value) });
        notice.textContent = "Replay manifest locked.";
        await saved();
      } catch (error) {
        notice.textContent = error.message;
        button.disabled = false;
      }
    });
    section.lastChild.replaceWith(form);
  }).catch(error => { section.lastChild.textContent = error.message; });
  return section;
}
