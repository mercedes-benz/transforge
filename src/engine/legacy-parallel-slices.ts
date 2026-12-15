// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { inspectDraft, sliceWorkspaceFiles, staticWebAsset } from "./legacy-slice-workspace.ts";
import { sliceDependencies, type LegacySlice, type SlicePlan } from "./legacy-slices.ts";

export function upstream(start: string, graph: ReadonlyMap<string, readonly string[]>) {
  const seen = new Set<string>();
  const queue = [...graph.get(start) ?? []];
  for (const id of queue) if (!seen.has(id)) {
    seen.add(id);
    queue.push(...graph.get(id) ?? []);
  }
  return seen;
}

export interface SliceFootprint { units: Set<string>; tracks: Set<string> }
type Work = { unit: { id: string; track: string } }[];

export function sliceGraph(plan: SlicePlan) {
  return { dependencies: sliceDependencies(plan), tracks: new Map(plan.tracks?.map(track => [track.id, track.dependsOn])) };
}

/** True when any unit or track of the work depends on, or is depended on by, the footprint. */
export function conflictsWith(graph: ReturnType<typeof sliceGraph>, footprint: SliceFootprint, work: Work) {
  const { units, tracks } = footprint;
  return work.some(({ unit }) => units.has(unit.id) || [...upstream(unit.id, graph.dependencies)].some(id => units.has(id)) ||
    [...units].some(id => upstream(id, graph.dependencies).has(unit.id)) ||
    [...upstream(unit.track, graph.tracks)].some(track => tracks.has(track)) ||
    [...tracks].some(track => upstream(track, graph.tracks).has(unit.track)));
}

export function addToFootprint(footprint: SliceFootprint, work: Work) {
  for (const { unit } of work) { footprint.units.add(unit.id); footprint.tracks.add(unit.track); }
}

/** Keep the frozen order; only speculate across independent adjacent slices. */
export function independentSlicePrefix(plan: SlicePlan, slices: readonly LegacySlice[], start: number, limit: number,
  relatedFiles: (slice: LegacySlice) => ReadonlySet<string>) {
  const graph = sliceGraph(plan);
  const footprint: SliceFootprint = { units: new Set<string>(), tracks: new Set<string>() }, files = new Set<string>();
  let count = 0;
  for (const slice of slices.slice(start, start + limit)) {
    const { input: { work } } = slice;
    const citations = [...relatedFiles(slice), ...work.flatMap(({ context }) => context.map(({ path }) => path))];
    if (citations.some(file => files.has(file)) || conflictsWith(graph, footprint, work)) break;
    addToFootprint(footprint, work);
    for (const file of citations) files.add(file);
    count++;
  }
  return count;
}

/** Check every draft before publishing any sibling's changes. Ignore unchanged tracked inputs. */
export async function validateParallelOutputs(target: string, drafts: readonly {
  draft: string; previous: ReadonlySet<string>; selected: ReadonlySet<string>;
}[], allowEmpty = false) {
  const claims = new Set<string>();
  const outputs: string[][] = [];
  for (const { draft, previous, selected } of drafts) {
    const sources = new Set(await inspectDraft(draft));
    const changed: string[] = [];
    for (const file of (await sliceWorkspaceFiles(draft)).sort()) {
      if (previous.has(file)) {
        if (!selected.has(file)) throw new Error("A slice tried to overwrite an unrelated candidate file.");
        if ((await readFile(path.join(target, file))).equals(await readFile(path.join(draft, file)))) continue;
      }
      if ([...previous].some(other => file.startsWith(other + "/") || other.startsWith(file + "/")))
        throw new Error("A slice tried to overwrite an unrelated candidate file.");
      if (claims.has(file) || [...claims].some(other => file.startsWith(other + "/") || other.startsWith(file + "/")))
        throw new Error("Parallel slices attempted to change overlapping candidate paths.");
      claims.add(file);
      changed.push(file);
    }
    if (!allowEmpty && !changed.some(file => sources.has(file) || staticWebAsset.test(file))) throw new Error("A parallel slice did not generate or modify any source files.");
    outputs.push(changed);
  }
  return outputs;
}
