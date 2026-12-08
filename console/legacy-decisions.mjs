// Implements legacy decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const lines = text => text.split("\n").filter(line => line.trim()).map(line => line.split("\t"));

/** Returns legacy Decision Fields. */
export function legacyDecisionFields(form, api, session, runReview) {
  const field = name => form.elements.namedItem(name);
  const panel = form.querySelector("[data-legacy-decisions]");
  const candidatePanel = form.querySelector("[data-file-exclusion-candidates]");
  const candidate = field("exclusionCandidate");
  const review = field("reviewExclusion");
  const exclusionsField = field("fileExclusions");
  let project, version, prior;
  review.addEventListener("click", () => {
    if (!candidate.value || lines(exclusionsField.value).some(([path]) => path === candidate.value)) return;
    exclusionsField.value += `${exclusionsField.value && !exclusionsField.value.endsWith("\n") ? "\n" : ""}${candidate.value}\t`;
    exclusionsField.focus();
    exclusionsField.setSelectionRange(exclusionsField.value.length, exclusionsField.value.length);
  });
  async function load(id) {
    project = id;
    version = undefined;
    candidatePanel.hidden = true;
    panel.hidden = !id || !session.canApprove;
    if (panel.hidden) return;
    const notice = panel.querySelector("output");
    notice.textContent = "Loading decisions…";
    field("saveLegacyDecisions").disabled = true;
    try {
      const run = new globalThis.URL(globalThis.location.href).searchParams.get("run");
      const query = run ? `?run=${encodeURIComponent(run)}` : "";
      const data = runReview?.initialReview ?? await api(runReview?.url ?? `/api/projects/${encodeURIComponent(id)}/legacy-decisions${query}`);
      if (project !== id) return;
      runReview?.showMetrics(data.metrics);
      runReview?.groups.show(data.groups);
      const { exclusions, libraries, schedule, database } = data.decisions;
      prior = data.decisions;
      version = runReview?.stateVersion ?? data.version;
      field("fileExclusions").value = exclusions.map(item => [item.path, item.reason].join("\t")).join("\n");
      candidate.replaceChildren(...(data.exclusionCandidates ?? []).map(({ path, category }) => {
        const option = form.ownerDocument.createElement("option");
        option.value = path;
        option.textContent = `[${category}] ${path}`;
        option.disabled = path.length > 500 || /[\\:\p{C}]/u.test(path);
        return option;
      }));
      candidatePanel.hidden = !candidate.options.length;
      review.disabled = ![...candidate.options].some(option => !option.disabled);
      field("libraryDecisions").value = libraries.map(({ id, disposition, reason }) =>
        [id, disposition.mode, disposition.replacement ?? "", reason].join("\t")).join("\n");
      field("schedulePath").value = schedule?.path ?? "";
      field("scheduleDigest").value = schedule?.sha256 ?? "";
      field("databaseMode").value = database.mode;
      field("databaseReference").value = database.path ?? database.name ?? "";
      field("sanitizedExportPath").value = database.sanitizedExport?.path ?? "";
      field("sanitizedExportDigest").value = database.sanitizedExport?.sha256 ?? "";
      notice.textContent = [!schedule && "Production schedule missing.", database.mode === "not-configured" && "Database access not configured.",
        !database.sanitizedExport && "Sanitized legacy export required for row parity."]
        .filter(Boolean).join(" ");
      field("saveLegacyDecisions").disabled = false;
    } catch (error) { if (project === id) notice.textContent = error.message; }
  }
  function collect() {
      if (!version) throw new Error("Wait for decisions to load.");
      const fileAssumptions = new Map(prior.exclusions.map(row => [row.path, row]));
      const libraryAssumptions = new Map(prior.libraries.map(row => [row.id, row]));
      const exclusions = lines(field("fileExclusions").value).map(row => {
        if (row.length !== 2) throw new Error("Use two tab-separated columns for file exclusions.");
        const previous = fileAssumptions.get(row[0]);
        return { path: row[0], reason: row[1], ...(previous?.reason === row[1] && { assumption: previous.assumption }) };
      });
      const libraries = lines(field("libraryDecisions").value).map(row => {
        if (row.length !== 4) throw new Error("Use four tab-separated columns for library decisions.");
        const [id, mode, replacement, reason] = row;
        const previous = libraryAssumptions.get(id);
        return { id, disposition: replacement ? { mode, replacement } : { mode }, reason,
          ...(previous?.reason === reason && previous.disposition.mode === mode &&
            (previous.disposition.replacement ?? "") === replacement && { assumption: previous.assumption }) };
      });
      const schedulePath = field("schedulePath").value.trim();
      const sha256 = field("scheduleDigest").value.trim();
      const mode = field("databaseMode").value;
      const reference = field("databaseReference").value.trim();
      const exportPath = field("sanitizedExportPath").value.trim();
      const exportDigest = field("sanitizedExportDigest").value.trim();
      const sanitizedExport = exportPath || exportDigest ? { path: exportPath, sha256: exportDigest } : undefined;
      const database = mode === "seed" ? { mode, path: reference, sanitizedExport } :
        mode === "secret-ref" ? { mode, name: reference, sanitizedExport } : { mode };
      const entries = runReview?.groups.apply(exclusions, libraries) ?? { exclusions, libraries };
      return { ...entries, schedule: schedulePath || sha256 ? { path: schedulePath, sha256 } : undefined, database };
  }
  field("saveLegacyDecisions").addEventListener("click", async () => {
    const id = project;
    if (!id || !version) return;
    const notice = panel.querySelector("output");
    field("saveLegacyDecisions").disabled = true;
    try {
      const data = await api(runReview?.url ?? `/api/projects/${encodeURIComponent(id)}/legacy-decisions`, {
        ...(runReview ? { stateVersion: version } : { version }), decisions: collect() });
      if (project !== id) return;
      version = data.version;
      notice.textContent = runReview ? "Submitted. The workflow is checking these decisions against the frozen inventory." : "Saved for future runs.";
      if (runReview) await runReview.saved();
    } catch (error) { if (project === id) notice.textContent = error.message; }
    finally { if (project === id && version) field("saveLegacyDecisions").disabled = false; }
  });
  return Object.assign(load, { collect });
}
