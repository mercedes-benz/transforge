// Implements collecting every screen before judging, with serialized legacy captures and one in-flight target capture per shard.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { screenVerdict } from "../engine/business-parity.ts";
import type { ParityScreen } from "../project/parity-schema.ts";
import { diffSha256, type ShardReport } from "./parity-aggregate.ts";
import { screenDiff, type ParityDiff } from "./parity-diff.ts";
import { ParityMismatchError } from "./parity-failure.ts";
import { routeGroup, serialQueue } from "./parity-shards.ts";

type Capture = (screen: ParityScreen) => Promise<unknown>;
export interface ShardPlan { count: number; place(screen: ParityScreen): number }
export interface CollectOptions {
  minSsim: number; legacyCapture: Capture; targetCapture: Capture; shards?: ShardPlan; onShard?(report: ShardReport): void;
}
type Entry = { id: string; screen: ParityScreen };
type Outcome = { id: string; group: string; scored?: ReturnType<typeof screenVerdict> & { captureSha256: string }; diff?: ParityDiff; message?: string };
const digest = (observations: unknown) => createHash("sha256").update(JSON.stringify(observations)).digest("hex");

/** Captures every screen, then returns the passing screens in manifest order or throws one mismatch listing every failure. */
export async function collectAllScreens(entries: readonly Entry[], options: CollectOptions) {
  const plan = options.shards ?? { count: 1, place: () => 0 };
  const legacy = serialQueue();
  const outcomes = new Map<string, Outcome>();
  const perShard = Array.from({ length: plan.count }, (_, index) => entries.filter(entry => plan.place(entry.screen) === index));
  const results = await Promise.allSettled(perShard.map(async (shard, index) => {
    for (const { id, screen } of shard) {
      const group = routeGroup(screen.candidatePath);
      try {
        const [reference, actual] = await Promise.all([legacy(() => options.legacyCapture(screen)), options.targetCapture(screen)]);
        const scored = screenVerdict(reference, actual, options.minSsim);
        outcomes.set(id, scored.passed ? { id, group, scored: { ...scored, captureSha256: digest([reference, actual]) } } :
          { id, group, diff: screenDiff(id, reference, actual, scored, options.minSsim), message: `${id}: SSIM ${scored.ssim.toFixed(4)} (minimum ${options.minSsim}), ` +
            `DOM score ${scored.dom}, text receipt ${scored.io ? "matches" : "differs"}` });
      } catch (error) {
        if (!(error instanceof ParityMismatchError)) throw error;
        outcomes.set(id, { id, group, message: `${id}: ${error.message}` });
      }
    }
    const groups = new Map<string, ShardReport["groups"][number]>();
    for (const { id } of shard) {
      const outcome = outcomes.get(id)!;
      const entry = groups.get(outcome.group) ?? { routeGroup: outcome.group, screens: 0, failed: [], diffSha256: [] };
      entry.screens++;
      if (!outcome.scored) entry.failed.push(id);
      if (outcome.diff) entry.diffSha256.push(diffSha256(outcome.diff));
      groups.set(outcome.group, entry);
    }
    options.onShard?.({ index, count: plan.count, groups: [...groups.values()].sort((a, b) => a.routeGroup < b.routeGroup ? -1 : 1) });
  }));
  const infrastructure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (infrastructure) throw infrastructure.reason;
  const ordered = entries.map(({ id }) => outcomes.get(id)!);
  const failed = ordered.filter(outcome => !outcome.scored);
  if (failed.length) {
    const listed = failed.slice(0, 5).map(outcome => outcome.id).join(", ");
    throw new ParityMismatchError(`Screen parity did not pass DOM, text and SSIM comparison for ${failed.length} screen${failed.length === 1 ? "" : "s"}: ${listed}` +
      `${failed.length > 5 ? ` and ${failed.length - 5} more` : ""}. ${failed[0]!.message}.`.slice(0, 1500),
    failed.find(outcome => outcome.diff)?.diff, failed.flatMap(outcome => outcome.diff ? [outcome.diff] : []), failed.map(outcome => outcome.id));
  }
  return ordered.map(({ id, scored }) => ({ id, ...scored! }));
}
