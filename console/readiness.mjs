// Displays read-only setup checks for Console administrators.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";

export function setupReadiness(doc, api, selectedProject) {
  const button = doc.querySelector("#open-readiness");
  const dialog = doc.querySelector("#readiness");
  const form = doc.querySelector("#readiness-form");
  const status = doc.querySelector("#readiness-status");
  const list = doc.querySelector("#readiness-checks");
  const project = form.elements.namedItem("project");
  let request = 0;
  button.hidden = false;
  button.addEventListener("click", () => {
    if (selectedProject()) project.value = selectedProject();
    status.textContent = "";
    list.replaceChildren();
    dialog.showModal();
  });
  doc.querySelector("#close-readiness").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { request += 1; });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const sequence = ++request;
    list.replaceChildren();
    status.textContent = "Checking readiness…";
    try {
      const result = await api(`/api/readiness?project=${encodeURIComponent(project.value)}`);
      if (request !== sequence) return;
      status.textContent = result.observedAt ? `Worker evidence: ${new Date(result.observedAt).toLocaleString()}` :
        "No current worker evidence is available.";
      const labels = { pass: "Pass", fail: "Fail", unverified: "Unverified" };
      list.replaceChildren(...result.checks.map(check => {
        const row = el("li");
        row.append(el("strong", `${check.label}: ${labels[check.status]}`));
        if (check.status !== "pass") row.append(el("p", check.remediation));
        return row;
      }));
    } catch (error) {
      if (request === sequence) status.textContent = error.message;
    }
  });
}
