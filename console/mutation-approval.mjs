// Implements mutation approval.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

/** Returns mutation Approval Panel. */
export function mutationApprovalPanel(summary, session, api, changed) {
  const section = el("section");
  const list = el("div", "Loading actions…");
  const notice = el("p");
  notice.setAttribute("aria-live", "polite");
  section.append(el("h2", "Approve parity mutations"), el("p", "Mutations stay disabled until individually approved for this candidate."),
    list, notice);
  const endpoint = `/api/runs/${encodeURIComponent(summary.id)}/mutation-approval`;
  async function render() {
    const view = await api(endpoint);
    const approved = new Set(view.approved);
    const items = view.actions.map(({ actionId, definitionSha256, ...definition }) => {
      const row = el("details");
      row.append(el("summary", actionId), el("p", `Request and snapshot SHA-256: ${definitionSha256}`),
        el("pre", JSON.stringify(definition, null, 2)));
      const button = Object.assign(el("button", approved.has(actionId) ? "Approved" : "Approve these requests and snapshot"), {
        type: "button", disabled: !session.canApprove || approved.has(actionId),
      });
      button.setAttribute("aria-label", `${button.textContent}: ${actionId}`);
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await api(endpoint, { actionId, definitionSha256, stateVersion: view.stateVersion });
          button.textContent = "Approved";
          notice.textContent = `Approved: ${actionId}`;
          await changed();
          if (section.isConnected) await render();
        } catch (error) {
          notice.textContent = error.message;
          button.disabled = false;
        }
      });
      row.append(button);
      return row;
    });
    list.replaceChildren(el("p", `Candidate: ${view.candidateSha}`), ...items);
  }
  void render().catch(error => { list.textContent = error.message; });
  return section;
}
