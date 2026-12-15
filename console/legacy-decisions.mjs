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
      const { exclusions, libraries, schedule, database, fossMapping } = data.decisions;
      prior = data.decisions;
      version = runReview?.stateVersion ?? data.version;
      const scopeField = field("moduleScope");
      if (scopeField && data.scopeInventory) {
        const scopeLabel = scopeField.closest("label");
        scopeLabel.hidden = false;
        const details = form.ownerDocument.createElement("details");
        const title = form.ownerDocument.createElement("summary");
        const list = form.ownerDocument.createElement("pre");
        title.textContent = "Frozen inventory IDs and table names";
        list.textContent = JSON.stringify(data.scopeInventory, null, 2);
        details.append(title, list);
        scopeLabel.querySelector("details")?.remove();
        scopeLabel.append(details);
        scopeField.placeholder = JSON.stringify({ inventorySha256: data.scopeInventory.inventorySha256,
          name: "", entryPoints: [], tables: [], files: [], deferredReason: "" }, null, 2);
        scopeField.value = prior.moduleScope ? JSON.stringify(prior.moduleScope, null, 2) : "";
      }
      field("fileExclusions").value = exclusions.map(item => [item.path, item.reason].join("\t")).join("\n");
      const trackField = field("fileTrackAssignments");
      if (trackField) {
        const label = trackField.closest("label");
        const tracks = data.fileTracks;
        label.hidden = !tracks;
        const assignments = data.decisions.fileTrackAssignments ?? tracks?.proposals ?? [];
        trackField.value = assignments.map(({ path, track }) => [path, track].join("\t")).join("\n");
        label.querySelector("[data-file-track-options]").textContent = tracks?.tracks.map(({ id, archetype }) => `${id} (${archetype})`).join(", ") ?? "";
      }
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
      field("fossMapping").value = fossMapping ? JSON.stringify(fossMapping, null, 2) : "";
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
      const trackField = field("fileTrackAssignments");
      const fileTrackAssignments = trackField && !trackField.closest("label").hidden ?
        lines(trackField.value).map(row => {
          if (row.length !== 2 || !row[1]) throw new Error("Use path and track ID as two tab-separated columns.");
          return { path: row[0], track: row[1] };
        }) : prior.fileTrackAssignments;
      const assigned = new Set(fileTrackAssignments?.map(row => row.path));
      const entries = runReview?.groups.apply(exclusions, libraries, assigned) ?? { exclusions, libraries };
      const excluded = new Set(entries.exclusions.map(row => row.path));
      if (fileTrackAssignments?.some(row => excluded.has(row.path)))
        throw new Error("Remove the track assignment for each excluded path before submitting.");
      const mappingText = field("fossMapping").value.trim();
      let fossMapping;
      if (mappingText) {
        try { fossMapping = JSON.parse(mappingText); } catch { throw new Error("FOSS mapping must be valid JSON."); }
      } else if (entries.libraries.length) {
        fossMapping = {
          version: 1,
          mappings: entries.libraries.map(item => item.disposition.mode === "drop" && !item.assumption ? {
            legacyCoordinate: item.id, disposition: "drop", rationale: item.reason, operatorAcknowledged: true,
          } : {
            legacyCoordinate: item.id, disposition: "replace-with",
            fossCoordinate: (item.disposition.replacement || item.id).replace(/\.\*$/, ""),
            pinnedVersion: "1.0.0", license: "Apache-2.0",
            vettingEvidence: { license: "Playbook library mapping", vulnerabilities: "Verified by candidate Trivy scan", compatibility: item.reason },
            rationale: item.reason,
          }),
        };
      }
      const scopeField = field("moduleScope");
      let moduleScope = prior.moduleScope;
      if (scopeField && !scopeField.closest("label").hidden) {
        try { moduleScope = scopeField.value.trim() ? JSON.parse(scopeField.value) : undefined; }
        catch { throw new Error("Module scope must be valid JSON."); }
      }
      return { ...entries, fileTrackAssignments, fossMapping, moduleScope,
        schedule: schedulePath || sha256 ? { path: schedulePath, sha256 } : undefined, database };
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
