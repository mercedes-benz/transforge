// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
export function playbookRevisionFields(form, api) {
  const panel = form.querySelector("#playbook-revision");
  const button = panel.querySelector("[data-adopt-playbook]");
  const digests = panel.querySelector("[data-revision-digests]");
  const notice = panel.querySelector("output");
  let sequence = 0, reviewed, path;
  const render = state => {
    panel.hidden = digests.hidden = false;
    panel.querySelector("[data-playbook-revision]").textContent = String(state.revision);
    panel.querySelector("[data-available-revision]").textContent = String(state.availableRevision);
    panel.querySelector("[data-current-digest]").textContent = state.currentDigest;
    panel.querySelector("[data-available-digest]").textContent = state.availableDigest;
    button.hidden = state.currentDigest === state.availableDigest;
    button.disabled = false;
  };
  button.addEventListener("click", async () => {
    if (!reviewed) return;
    const request = sequence;
    button.disabled = true;
    try {
      const { revision, currentDigest, availableDigest } = reviewed;
      const receipt = await api(path, { revision, currentDigest, availableDigest });
      if (request !== sequence) return;
      reviewed = { revision: receipt.revision, availableRevision: receipt.revision, currentDigest: receipt.digest, availableDigest: receipt.digest };
      render(reviewed);
      notice.textContent = "Bundled revision adopted for new runs. Earlier run snapshots are unchanged.";
    } catch (error) {
      if (request !== sequence) return;
      button.disabled = error.status === 409;
      notice.textContent = error.message;
    }
  });
  return async (project, playbook) => {
    const request = ++sequence;
    panel.hidden = digests.hidden = button.hidden = true;
    notice.textContent = "";
    reviewed = undefined;
    if (!project || !playbook) return;
    path = `/api/projects/${encodeURIComponent(project)}/playbooks/${encodeURIComponent(playbook)}/revision`;
    try {
      const state = await api(path);
      if (request !== sequence) return;
      reviewed = state;
      render(state);
    } catch (error) {
      if (request !== sequence || error.status === 404) return;
      panel.hidden = false;
      notice.textContent = error.message;
    }
  };
}
