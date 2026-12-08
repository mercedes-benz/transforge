// Implements legacy decision metrics.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { LegacyGateMetrics } from "../../modules/decision-rules/index.ts";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";

/** Returns legacy Decision Metrics. */
export function legacyDecisionMetrics(inventory: LegacyInventory, decisions?: LegacyDecisions) {
  const neededExclusions = new Set(inventory.files.filter(file => !file.assigned).map(file => file.path));
  const exclusions = new Set(decisions?.exclusions.map(item => item.path));
  const neededLibraries = new Set([...inventory.libraries.imports.map(item => item.name), ...inventory.libraries.jars]);
  const dispositions = new Set(decisions?.libraries.map(item => item.id));
  const missingExclusions = [...neededExclusions].filter(file => !exclusions.has(file));
  const invalidExclusions = [...exclusions].filter(file => !neededExclusions.has(file));
  const missingLibraries = [...neededLibraries].filter(id => !dispositions.has(id));
  const invalidLibraries = [...dispositions].filter(id => !neededLibraries.has(id));
  const gates = {
    "file-assignment": missingExclusions.length || invalidExclusions.length ? "failed" : "passed",
    "library-disposition": missingLibraries.length || invalidLibraries.length ? "failed" : "passed",
  } satisfies LegacyGateMetrics;
  const database = decisions?.database;
  const assumedCount = [...(decisions?.exclusions ?? []), ...(decisions?.libraries ?? [])]
    .filter(item => item.assumption?.mode === "assumed").length;
  return { gates, assumedCount, missingExclusions, invalidExclusions, missingLibraries, invalidLibraries,
    missingInputs: [!decisions?.schedule ? "production-schedule" : undefined,
      !database || database.mode === "not-configured" ? "database-access" :
        !database.sanitizedExport ? "sanitized-seed-export" : undefined]
      .filter(value => value !== undefined) };
}
