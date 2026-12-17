// Implements the opt-in DAG-wide slice scheduler: non-adjacent fan-out with frozen-order commits.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { sharedBus, dedupeId } from "../esb/bus/index.ts";
import { git } from "./fsutil.ts";
import { addToFootprint, conflictsWith, independentSlicePrefix, sliceGraph, type SliceFootprint } from "./legacy-parallel-slices.ts";
import type { LegacySlice, SlicePlan } from "./legacy-slices.ts";
import type { Stage } from "./types.ts";

export const overlaps = (a: string, b: string) => a === b || a.startsWith(b + "/") || b.startsWith(a + "/");

/** Ascending indices that can run from the same candidate commit; always starts at `start`. */
export function readySliceSet(plan: SlicePlan, slices: readonly LegacySlice[], start: number, limit: number,
  relatedFiles: (slice: LegacySlice) => ReadonlySet<string>, lookahead = limit * 4) {
  const graph = sliceGraph(plan);
  const citations = (slice: LegacySlice) => [...relatedFiles(slice), ...slice.input.work.flatMap(({ context }) => context.map(({ path }) => path))];
  const seen: SliceFootprint = { units: new Set<string>(), tracks: new Set<string>() };
  const selected = [start], claimed = citations(slices[start]!);
  addToFootprint(seen, slices[start]!.input.work);
  for (let index = start + 1; index < Math.min(slices.length, start + lookahead) && selected.length < limit; index++) {
    const { input: { work } } = slices[index]!, files = citations(slices[index]!);
    if (!conflictsWith(graph, seen, work) && !files.some(file => claimed.some(other => overlaps(file, other)))) {
      selected.push(index);
      claimed.push(...files);
    }
    addToFootprint(seen, work);
  }
  return selected;
}

/** A draft built on `base` is still valid on `head` when head descends from base and touched none of the draft's paths. */
export function rebaseSafe(target: string, base: string, head: string, claimed: Iterable<string>) {
  try { git(target, ["merge-base", "--is-ancestor", base, head]); } catch { return false; }
  const changed = git(target, ["diff", "--name-only", "--no-renames", "-z", base, head]).split("\0").filter(Boolean);
  const paths = [...claimed];
  return !changed.some(file => paths.some(other => overlaps(file, other)));
}

/** Chooses the slice indices of the next batch; journals the choice so a replay never re-plans it. */
export async function planBatch(stage: Pick<Stage, "run">, dag: boolean, plan: SlicePlan, slices: readonly LegacySlice[], index: number,
  limit: number, relatedFiles: (slice: LegacySlice) => ReadonlySet<string>, capacity: () => Promise<number>) {
  if (dag) {
    const ready = readySliceSet(plan, slices, index, limit, relatedFiles);
    return ready.length < 2 ? [] : stage.run(`enterprise:parallel-set:${index + 1}`, async () => ready.slice(0, await capacity()));
  }
  const count = independentSlicePrefix(plan, slices, index, limit, relatedFiles);
  if (count < 2) return [];
  const width = await stage.run(`enterprise:parallel-width:${index + 1}`, async () => Math.min(count, await capacity()));
  return Array.from({ length: width }, (_, offset) => index + offset);
}

/** Best-effort wake-up hint; never delays or fails a run. */
export function publishSliceDispatch(stage: Pick<Stage, "scaling">, runDir: string, slice: LegacySlice, index: number) {
  if (!stage.scaling?.esb) return;
  const ui = slice.input.work.some(({ entryPoint }) => entryPoint && !("api" in entryPoint) && entryPoint.requiredApi.length > 0);
  void sharedBus().then(bus => bus?.publish(ui ? "slice.dispatch.ui" : "slice.dispatch.domain", path.basename(runDir),
    { sliceId: slice.id, index: index + 1, lane: ui ? "ui" : "domain" }, dedupeId(path.basename(runDir), slice.id, "dispatch"))).catch(() => {});
}
