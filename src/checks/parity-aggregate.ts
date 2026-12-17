// Implements the diff aggregator: one file per candidate that groups failing screens by route group.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { writeJson } from "../engine/fsutil.ts";
import { dedupeId, sharedBus } from "../esb/bus/index.ts";
import type { ParityDiff } from "./parity-diff.ts";

export interface ParityAggregateGroup { routeGroup: string; screens: string[]; diffSha256: string[] }
export interface ParityAggregate { version: 1; candidateSha: string; groups: ParityAggregateGroup[] }
export interface ParityAggregateContext { candidateSha: string; groupOf(screenId: string): string }
export interface ShardReport { index: number; count: number; groups: { routeGroup: string; screens: number; failed: string[]; diffSha256: string[] }[] }

export const parityAggregateFile = (runDir: string, candidateSha: string) =>
  path.join(runDir, "inventory", "parity-diff", `aggregate-${candidateSha}.json`);
export const diffSha256 = (diff: ParityDiff) => createHash("sha256").update(JSON.stringify(diff)).digest("hex");

/** Groups failing screens (manifest order within a group) by route group, sorted by group name. */
export function buildAggregate(candidateSha: string, failed: readonly string[], diffs: readonly ParityDiff[], groupOf: (screenId: string) => string): ParityAggregate {
  const groups = new Map<string, ParityAggregateGroup>();
  for (const screenId of failed) {
    const routeGroup = groupOf(screenId);
    const group = groups.get(routeGroup) ?? { routeGroup, screens: [], diffSha256: [] };
    group.screens.push(screenId);
    const diff = diffs.find(item => item.screenId === screenId);
    if (diff) group.diffSha256.push(diffSha256(diff));
    groups.set(routeGroup, group);
  }
  return { version: 1, candidateSha, groups: [...groups.values()].sort((a, b) => a.routeGroup < b.routeGroup ? -1 : a.routeGroup > b.routeGroup ? 1 : 0) };
}

export const writeAggregate = (runDir: string, aggregate: ParityAggregate) =>
  writeJson(parityAggregateFile(runDir, aggregate.candidateSha), aggregate);

/** Best-effort wake-up hints, one per (shard, route group); never delays or fails a run. */
export function publishShardReport(context: { runId: string; candidateSha: string; esb: boolean }, report: ShardReport) {
  if (!context.esb) return;
  void sharedBus().then(bus => Promise.all(report.groups.map(group => bus?.publish("parity.diff", context.runId, {
    candidateSha: context.candidateSha, shard: { index: report.index, count: report.count }, routeGroup: group.routeGroup.slice(0, 80),
    passed: group.failed.length === 0, mismatches: group.failed.length, diffSha256: group.diffSha256.slice(0, 400),
  }, dedupeId(context.runId, "parity", context.candidateSha, report.index, group.routeGroup))))).catch(() => {});
}
