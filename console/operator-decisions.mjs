// Implements operator decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { el } from "./detail.mjs";
import { blockCard } from "./block-card.mjs";
import { decisionGroupControls } from "./decision-groups.mjs";
import { legacyDecisionFields } from "./legacy-decisions.mjs";
import { reviewTabs } from "./review-tabs.mjs";

/** Returns operator Decisions Panel. */
export function operatorDecisionsPanel(summary, session, api, saved, initialReview, locked = false) {
  const section = el("section", undefined, initialReview ? undefined : "operator-review");
  if (initialReview || !session.canApprove) section.append(el("h2", "Operator decisions"));
  const url = `/api/runs/${encodeURIComponent(summary.id)}/operator-decisions`;
  const counts = el("p", "Loading decision blockers…");
  counts.setAttribute("role", "status");
  let tabs;
  const showMetrics = metrics => {
    tabs?.update(metrics);
    counts.textContent = `${metrics.missingExclusions.length} files still need assignment or exclusion · ${metrics.missingLibraries.length} library dispositions missing · ${metrics.missingInputs.length} required inputs missing · ${metrics.invalidExclusions.length + metrics.invalidLibraries.length + (metrics.invalidAssignments?.length ?? 0)} invalid entries`;
    for (const [label, values] of [["Required inputs", metrics.missingInputs], ["Missing library IDs", metrics.missingLibraries],
      ["Invalid exclusions", metrics.invalidExclusions], ["Invalid track assignments", metrics.invalidAssignments ?? []],
      ["Invalid library IDs", metrics.invalidLibraries]]) {
      if (!values.length) continue;
      const details = el("details");
      details.append(el("summary", label), el("pre", values.join("\n")));
      counts.after(details);
    }
  };
  section.append(counts);
  if (!session.canApprove) {
    void api(url).then(({ metrics }) => showMetrics(metrics)).catch(error => { counts.textContent = error.message; });
    section.append(el("p", "An approver must submit these decisions."));
    return section;
  }
  const form = el("form");
  const grid = el("div", undefined, "integration-grid");
  const inventory = blockCard({ icon: "inventory", title: initialReview ? "Files & Libraries Inventory" : "Files and tracks", subtitle: "Frozen inventory and explicit operator decisions" });
  const database = blockCard({ icon: "database", title: "Database & Seed Baseline", subtitle: "Use an operator-provided seed fixture or a read-only snapshot Secret." });
  const schedule = blockCard({ icon: "clock", title: "Production Schedule", subtitle: "Supply the reviewed schedule artifact and its digest." });
  const auto = Object.assign(el("input"), { type: "checkbox", checked: Boolean(initialReview) });
  const autoLabel = el("label", undefined, "integration-toggle");
  autoLabel.append(auto, "Auto-Approve Grouped Plan");
  const groups = decisionGroupControls(auto);
  const fields = globalThis.document.querySelector("[data-legacy-decisions]").cloneNode(true);
  const move = (name, card) => card.append(fields.querySelector(`[name="${name}"]`).closest("label"));
  inventory.append(autoLabel, el("p", initialReview ? "Proposals and shown assumptions are submitted only when you lock the contract." :
    "Only proposed groups are staged. Unmapped items still need your decision.", "integration-subtitle"),
    groups.section, fields.querySelector("[data-file-exclusion-candidates]"));
  const libraries = initialReview ? inventory : blockCard({ icon: "inventory", title: "Libraries", subtitle: "Review dispositions and approved replacement mappings." });
  for (const name of ["fileExclusions", "fileTrackAssignments", "moduleScope"]) move(name, inventory);
  for (const name of ["libraryDecisions", "fossMapping"]) move(name, libraries);
  for (const name of ["schedulePath", "scheduleDigest"]) move(name, schedule);
  for (const name of ["databaseMode", "databaseReference", "sanitizedExportPath", "sanitizedExportDigest"]) move(name, database);
  if (initialReview) {
    grid.append(inventory, database, schedule);
    fields.prepend(grid);
  } else {
    tabs = reviewTabs([["Files and tracks", inventory], ["Libraries", libraries], ["Schedule", schedule], ["Database baseline", database]]);
    fields.prepend(tabs.section);
  }
  form.append(fields);
  const submit = fields.querySelector('[name="saveLegacyDecisions"]');
  submit.textContent = "Submit decisions for this run";
  if (!initialReview) {
    const footer = el("footer", undefined, "step-footer review-submit");
    footer.append(submit, fields.querySelector("output"));
    fields.append(footer);
  }
  form.addEventListener("submit", event => event.preventDefault());
  section.append(form);
  const load = legacyDecisionFields(form, api, session, { url, stateVersion: summary.stateVersion, showMetrics, groups, saved, initialReview });
  void load(summary.id);
  if (initialReview) {
    form.id = "run-nfr-inventory-decisions";
    fields.querySelector('[name="saveLegacyDecisions"]').hidden = true;
    for (const control of grid.querySelectorAll("input, select, textarea, button")) {
      control.setAttribute("form", form.id);
      if (locked) control.disabled = true;
    }
    return { section, inventory, database, schedule, collect: locked ? () => initialReview.decisions : load.collect };
  }
  return section;
}
