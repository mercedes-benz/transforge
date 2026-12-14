// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

export function twinContractPanel(summary, session, api, saved) {
  const endpoint = `/api/runs/${encodeURIComponent(summary.id)}/twin-contract`;
  const section = el("section");
  const review = el("pre", "Loading contract…");
  const notice = el("p");
  notice.setAttribute("aria-live", "polite");
  section.append(el("h2", "Freeze interface contract"), review, notice);
  void api(endpoint).then(({ contract, digest }) => {
    review.textContent = JSON.stringify(contract, null, 2);
    section.insertBefore(el("p", `SHA-256: ${digest}`), review);
    if (!session.canApprove) return;
    const form = el("form");
    const label = el("label", "Approval reason");
    const reason = Object.assign(el("textarea"), { required: true, maxLength: 500 });
    const submit = Object.assign(el("button", "Approve this contract"), { type: "submit" });
    label.append(reason);
    form.append(label, submit);
    section.append(form);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await api(endpoint, { digest, reason: reason.value.trim() });
        notice.textContent = "Approval submitted.";
        await saved();
      } catch (error) {
        notice.textContent = error.message;
        submit.disabled = false;
      }
    });
  }).catch(error => { review.textContent = error.message; });
  return section;
}
