// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";
import type { LegacyTrack } from "./legacy-plan.ts";

/** Propose reviewable file ownership; ambiguous or unmatched paths get no default. */
export function proposeFileTracks(inventory: LegacyInventory, tracks: readonly LegacyTrack[],
  decisions?: LegacyDecisions) {
  const configured = tracks.filter(track => track.globs?.length);
  if (!configured.length) return;
  const excluded = new Set(decisions?.exclusions.map(item => item.path));
  const proposals = inventory.files.flatMap(({ path, assigned, category }) => {
    if (assigned || excluded.has(path) || path.length > 500 || /[\\:\p{C}]/u.test(path)) return [];
    const matches = configured.filter(track => track.globs?.some(glob => posix.matchesGlob(path, glob)));
    return matches.length === 1 ? [{ path, track: matches[0]!.id, category: category ?? "unclassified" }] : [];
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { tracks: configured.map(({ id, archetype }) => ({ id, archetype })), proposals };
}

/** Turn reviewed retained files into bounded source-context work units. */
export function reviewedFileUnits(assignments: NonNullable<LegacyDecisions["fileTrackAssignments"]>) {
  return [...assignments].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(({ path, track }) => {
    const id = `file:${createHash("sha256").update(path).digest("hex")}`;
    const kind = "file" as const;
    return { unit: { id, track, kind, dependsOn: [] as string[] },
      node: { id, kind, name: path, citations: [{ path, line: 1 }] } };
  });
}
