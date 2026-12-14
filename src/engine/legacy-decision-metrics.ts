// Implements legacy decision metrics.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { LegacyGateMetrics } from "../../modules/decision-rules/index.ts";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";

/** Returns legacy Decision Metrics. */
export function legacyDecisionMetrics(inventory: LegacyInventory, decisions?: LegacyDecisions,
  tracks: readonly { id: string; globs?: readonly string[] }[] = []) {
  const neededExclusions = new Set(inventory.files.filter(file => !file.assigned).map(file => file.path));
  const exclusions = new Set(decisions?.exclusions.map(item => item.path));
  const neededLibraries = new Set([...inventory.libraries.imports.map(item => item.name), ...inventory.libraries.jars]);
  const dispositions = new Set(decisions?.libraries.map(item => item.id));
  const trackIds = new Set(tracks.filter(track => track.globs?.length).map(track => track.id));
  const assigned = new Set<string>();
  const invalidAssignments: string[] = [];
  for (const { path, track } of decisions?.fileTrackAssignments ?? []) {
    if (!neededExclusions.has(path) || !trackIds.has(track) || exclusions.has(path)) invalidAssignments.push(path);
    else assigned.add(path);
  }
  const missingExclusions = [...neededExclusions].filter(file => !exclusions.has(file) && !assigned.has(file));
  const invalidExclusions = [...exclusions].filter(file => !neededExclusions.has(file));
  const missingLibraries = [...neededLibraries].filter(id => !dispositions.has(id));
  const invalidLibraries = [...dispositions].filter(id => !neededLibraries.has(id));
  const gates = {
    "file-assignment": missingExclusions.length || invalidExclusions.length || invalidAssignments.length ? "failed" : "passed",
    "library-disposition": missingLibraries.length || invalidLibraries.length ? "failed" : "passed",
  } satisfies LegacyGateMetrics;
  const database = decisions?.database;
  const assumedCount = [...(decisions?.exclusions ?? []), ...(decisions?.libraries ?? [])]
    .filter(item => item.assumption?.mode === "assumed").length;
  return { gates, assumedCount, missingExclusions, invalidExclusions, missingLibraries, invalidLibraries,
    ...(invalidAssignments.length && { invalidAssignments }),
    missingInputs: [!decisions?.schedule ? "production-schedule" : undefined,
      !database || database.mode === "not-configured" ? "database-access" :
        !database.sanitizedExport ? "sanitized-seed-export" : undefined]
      .filter(value => value !== undefined) };
}
