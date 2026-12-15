// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const percent = value => value === null || value === undefined ? "playbook default" : String(value);

export function parityThresholdFields(form, api) {
  const panel = form.querySelector("#parity-threshold");
  const input = panel.querySelector("[data-parity-minssim]");
  const save = panel.querySelector("[data-save-parity-threshold]");
  const reset = panel.querySelector("[data-reset-parity-threshold]");
  const notice = panel.querySelector("output");
  let sequence = 0, reviewed, path;
  const render = state => {
    reviewed = state;
    panel.hidden = false;
    panel.querySelector("[data-playbook-minssim]").textContent = state.playbookMinSsim === null ? "none" : String(state.playbookMinSsim);
    panel.querySelector("[data-project-minssim]").textContent = percent(state.projectMinSsim);
    panel.querySelector("[data-parity-set-by]").textContent = state.by === null ? "" : `Set by ${state.by} at ${state.at}`;
    input.value = String(state.effectiveMinSsim ?? "");
    save.disabled = false;
    reset.disabled = state.projectMinSsim === null;
  };
  const submit = async minSsim => {
    if (!reviewed) return;
    const request = sequence;
    save.disabled = reset.disabled = true;
    try {
      const state = await api(path, { minSsim, currentDigest: reviewed.digest });
      if (request !== sequence) return;
      render(state);
      notice.textContent = "Applies to new runs. Running runs keep the threshold frozen at launch.";
    } catch (error) {
      if (request !== sequence) return;
      save.disabled = false;
      reset.disabled = reviewed.projectMinSsim === null;
      notice.textContent = error.status === 403 ? "Changing the parity threshold requires an approver." : error.message;
    }
  };
  save.addEventListener("click", () => {
    const value = Number(input.value);
    if (!(value >= 0.5 && value <= 1)) { notice.textContent = "Enter a minimum SSIM between 0.5 and 1."; return Promise.resolve(); }
    return submit(value);
  });
  reset.addEventListener("click", () => submit(null));
  return async project => {
    const request = ++sequence;
    panel.hidden = true;
    notice.textContent = "";
    reviewed = undefined;
    if (!project) return;
    path = `/api/projects/${encodeURIComponent(project)}/parity-threshold`;
    try {
      const state = await api(path);
      if (request !== sequence) return;
      if (state.playbookMinSsim === null && state.projectMinSsim === null) return;
      render(state);
    } catch (error) {
      if (request !== sequence || error.status === 404 || error.status === 403) return;
      panel.hidden = false;
      notice.textContent = error.message;
    }
  };
}
