// Implements slice generation for the legacy draft: scoped slice inputs, parallel batches and frozen-order commits.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { restoreWorkspaceArchive } from "../agents/workspace-transfer.ts";
import { changedPaths, git, removeTree, writeJson } from "./fsutil.ts";
import { validateParallelOutputs } from "./legacy-parallel-slices.ts";
import { webTemplateInstructions } from "./legacy-web-template.ts";
import { entryHandler } from "./legacy-entry-points.ts";
import { copyWorkspaceInputs, sliceCommitPaths } from "./legacy-slice-workspace.ts";
import { readSliceCommit } from "./legacy-slice-receipt.ts";
import { planBatch, publishSliceDispatch, rebaseSafe } from "./legacy-slice-scheduler.ts";
import { sliceApiInstructions } from "./slice-context.ts";
import { checkpointSlice } from "./takeover-replay.ts";
import { takeoverStep } from "./takeover-step.ts";
import { sliceLayoutInstructions } from "./legacy-layout-inputs.ts";
import { replayExpectationInstructions } from "./replay-expectations.ts";
import type { DraftContext } from "./legacy-draft-context.ts";
import { runWave } from "./legacy-draft-waves.ts";
import { waveSize } from "./legacy-draft-context.ts";

export async function generateSlices(c: DraftContext) {
  const { stage, agent, runDir, target, ledger, plan, checkpoint, revision, mountRevision, revisionInstructions, npmInstructions, mount, prepareTurn, finishTurn, slices, prior, firstUnstarted, coveredUnits, prompt, revisedPrompt, throughCheckpoint, completedUnits, filesByUnit, dag, batchLimit, turnLimits, unitDeps, manifest } = c;
  function relatedFiles(slice: typeof slices[number]) {
    const related = new Set<string>();
    for (const packet of slice.input.work) {
      for (const id of [packet.unit.id, ...unitDeps.get(packet.unit.id) ?? []])
        for (const file of filesByUnit.get(id) ?? []) related.add(file);
      const entry = packet.entryPoint;
      if (entry && "api" in entry) { related.add(entryHandler(entry).file); related.add(entry.api.file); }
      else if (entry) {
        related.add(entry.file);
        for (const api of entry.requiredApi) related.add(api.file);
      }
    }
    return related;
  }
  async function prepareSlice(index: number) {
    const slice = slices[index]!, input = path.join(runDir, "enterprise-context", slice.id);
    await removeTree(input);
    await mkdir(path.join(input, "contract"), { recursive: true });
    await mkdir(path.join(input, "legacy"));
    await writeFile(path.join(input, "contract", "units.json"), JSON.stringify(revision ? { ...slice.input, rules: revision.rules } : slice.input));
    const expectations = await replayExpectationInstructions(runDir, input, slice.input.work.map(packet => packet.unit.id), stage.assets) + await sliceLayoutInstructions(runDir, input, slice.input.work, stage.assets) +
      (stage.scaling?.contextManifest ? await sliceApiInstructions(input, slice.input.work, stage.assets) : "") +
      await webTemplateInstructions(input, stage.assets, slice.input.work.some(packet => packet.entryPoint && "requiredApi" in packet.entryPoint));
    await mountRevision(input);
    await mount(input);
    await copyWorkspaceInputs(path.join(runDir, "source"), path.join(input, "legacy"),
      new Set([...slice.input.work.flatMap(packet => packet.context.map(citation => citation.path)),
        ...plan.nodes.filter(node => node.kind === "file").map(node => node.name).slice(0, 64)]));
    publishSliceDispatch(stage, runDir, slice, index);
    return prepareTurn(`enterprise-generate-${index + 1}`,
      (index + 1 >= firstUnstarted ? revisedPrompt : prompt) + revisionInstructions + npmInstructions + expectations,
      "primary", input, slice.id, relatedFiles(slice));
  }
  async function prepareBatch(indices: number[]) {
    if (changedPaths(target).length) throw new Error("Cannot dispatch slices onto a dirty candidate.");
    await stage.verifyContract?.();
    const prepared = await Promise.all(indices.map(at => prepareSlice(at)));
    const results = await agent.runBatch!(prepared.map(item => item.request), turnLimits);
    const output = await validateParallelOutputs(target, prepared.map(({ request, scope }) => ({
      draft: request.cwd, previous: scope!.previous, selected: scope!.selected,
    })));
    return prepared.map(({ scope, request, ...item }, i) => ({ ...item, request: { label: request.label, cwd: request.cwd },
      result: { ...results[i]!, lastMessage: "" }, paths: output[i]!, previous: [...scope!.previous], selected: [...scope!.selected] }));
  }
  let batch = new Map<number, Awaited<ReturnType<typeof prepareBatch>>[number]>(), batchHead = 0, batchEnd = 0;
  for (const [index, slice] of slices.entries()) {
    if (index + 1 === prior.firstUnstarted) for (const unit of coveredUnits) completedUnits.add(unit);
    const rawChosen = index >= throughCheckpoint && index >= batchEnd && batchLimit > 1 ?
      await planBatch(stage, dag, plan, slices, index, batchLimit, relatedFiles, () => agent.batchCapacity!(turnLimits)) : [];
    const chosen = checkpoint ? rawChosen.filter(at => Math.floor(at / waveSize) === Math.floor(index / waveSize)) : rawChosen;
    if (chosen.length > 1) {
      const prepared = await stage.run(`enterprise:parallel:${index + 1}`, () => prepareBatch(chosen));
      batch = new Map(chosen.map((at, i) => [at, prepared[i]!]));
      batchHead = index;
      batchEnd = chosen.at(-1)! + 1;
    }
    const pending = batch.get(index);
    const commit = index < throughCheckpoint ? await checkpointSlice(ledger, index + 1, slice.id) :
      await takeoverStep(stage, runDir, `enterprise:generate:${index + 1}`, async recovered => {
        await revision?.provision();
      if (changedPaths(target).length) throw new Error("Cannot dispatch a slice onto a dirty candidate.");
      const head = git(target, ["rev-parse", "HEAD"]);
      let commit: string, discarded: string | undefined;
      if (readSliceCommit(target, head)?.id === slice.id) commit = head;
      else if (pending && !(discarded = dag && index !== batchHead && !rebaseSafe(target, pending.base, head, [...pending.paths, ...pending.selected]) ? "rebase-conflict" : undefined)) {
        const { base, previous, selected, paths, result, ...prepared } = pending;
        const expected = index === batchHead ? base : dag ? head : await checkpointSlice(ledger, index, slices[index - 1]!.id);
        if (head !== expected) throw new Error("The parallel slice candidate base changed unexpectedly.");
        await stage.verifyContract?.();
        commit = await finishTurn({ ...prepared, base: expected, scope: {
          previous: new Set(previous), selected: new Set(selected), hasCandidateContext: true, writable: undefined,
        } }, result, false, undefined, paths);
      } else {
        const prepared = await prepareSlice(index);
        if (recovered) await restoreWorkspaceArchive(prepared.request.cwd, recovered.archive, recovered.sha256);
        await stage.verifyContract?.();
        const result = !recovered && await agent.run(prepared.request, turnLimits);
        commit = await finishTurn(prepared, result, false, recovered);
      }
      const completed = readSliceCommit(target, commit);
      if (!completed || completed.id !== slice.id) throw new Error("Generated slice commit did not match the frozen plan.");
      await writeJson(path.join(ledger, `${index + 1}.json`), { ...manifest[index], status: "generated", commit, ...completed, ...(discarded && { discarded }) });
      return commit;
    });
    if (stage.liveRecovery && index < throughCheckpoint) {
      if (readSliceCommit(target, commit)?.id !== slice.id) throw new Error("Invalid recovered slice commit.");
      git(target, ["merge-base", "--is-ancestor", commit, "HEAD"]);
    }
    const produced = sliceCommitPaths(target, commit);
    for (const packet of slice.input.work) {
      const files = filesByUnit.get(packet.unit.id) ?? new Set<string>();
      for (const file of produced) files.add(file);
      filesByUnit.set(packet.unit.id, files);
      if (packet.packet === packet.packets) completedUnits.add(packet.unit.id);
    }
    if (checkpoint && index >= throughCheckpoint && ((index + 1) % waveSize === 0 || index + 1 === slices.length)) await runWave(c, index);
  }
}
