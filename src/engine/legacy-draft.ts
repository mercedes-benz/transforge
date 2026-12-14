// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { type Agent, type AgentBudget } from "../agents/agent.ts";
import { executionPolicy } from "../config/env.ts";
import { renderPrompt, renderPromptV2 } from "../agents/assets.ts";
import type { ArchitectureContract } from "../project/architecture.ts";
import { writeJson } from "./fsutil.ts";
import { applyGenerationBudget, generationBudgetFile, plannedGenerationBudget } from "./generation-budget.ts";
import { readPlanV2, usePlanV2 } from "./legacy-plan-v2.ts";
import { offlineCatalogs } from "./legacy-offline-catalogs.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";
import { reviseLegacySlices } from "./legacy-slice-revision.ts";
import { reviseGenerationStepLimit } from "./legacy-step-revision.ts";
import { gateVerifyPublisher } from "./gate-events.ts";
import { legacySlices, sliceDependencies, type SlicePlan } from "./legacy-slices.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { checkpointWave, replayableDraft, type DraftReplay } from "./takeover-replay.ts";
import { createTurns } from "./legacy-draft-turns.ts";
import { generateSlices } from "./legacy-draft-slices.ts";
import { verifyAndRepair } from "./legacy-draft-verify.ts";
import { waveSize, type DraftAdaptiveBudget, type DraftCheckpoint, type DraftContext, type DraftGate, type DraftRevision, type DraftStage } from "./legacy-draft-context.ts";
export const generateLegacyDraft = replayableDraft(draftAttempt);
async function draftAttempt(replay: DraftReplay | undefined, stage: DraftStage, agent: Agent, runDir: string, plan: SlicePlan, rules: LockedNfrRules,
  gate: DraftGate,
  loop: { maxConvertIterations: number; stagnationWindow?: number }, budget: number, architecture?: ArchitectureContract,
  review?: (round: number) => Promise<(action: string) => boolean>,
  adaptiveBudget?: DraftAdaptiveBudget,
  checkpoint?: DraftCheckpoint,
  revision?: DraftRevision) {
  const target = path.join(runDir, "target"), drafts = path.join(runDir, "enterprise-drafts");
  const announceGate = gateVerifyPublisher(stage, runDir, target);
  const retain = (step: string, sha: string) => stage.retainCandidate?.(replay ? `${step}-replay-${replay.requestId}` : step, sha);
  const splitBudget = adaptiveBudget && "perTurnRawCeiling" in adaptiveBudget.settings ? adaptiveBudget.settings.perTurnRawCeiling : undefined;
  async function mountRevision(input: string) {
    if (!revision) return;
    await writeFile(path.join(input, "contract", "nfr-revision.json"), JSON.stringify(revision.packet));
  }
  const revisionInstructions = revision ? "\n" + await legacyPromptFragment("legacy-revision-v2", stage.assets) : "";
  const { prepareTurn, finishTurn, turn } = createTurns({ stage, getAgent: () => agent, target, drafts, budget, splitBudget });
  const { cachedDependencies, npmInstructions, planInstructions, repairInstructions, mount } = await offlineCatalogs(stage.targetStack, stage.assets);
  async function dispatchPrompt(name: string, data: object = {}) {
    const rendered = await renderPromptV2(name, { ...data, cachedDependencies }, stage.assets);
    if (!cachedDependencies || rendered.includes(cachedDependencies)) return rendered;
    return rendered + "\n\n" + await renderPrompt("offline-dependencies", { cachedDependencies }, stage.assets);
  }
  const { targetStack } = stage;
  const planningPrompt = await renderPromptV2("generate-slice", { cachedDependencies: "", targetStack }, stage.assets);
  const prompt = planningPrompt + await planInstructions();
  const planningBudget = Math.min(budget, stage.slicePlanningTokens ?? budget);
  const original = await legacySlices(runDir, plan, rules, architecture, planningPrompt, planningBudget, stage.trackBudgets);
  const ledger = path.join(runDir, "inventory", "generation-slices");
  const describe = ({ id, estimatedRawTokens, input }: typeof original[number]) => ({
    id, estimatedRawTokens, packets: input.work.map(({ unit, anchor, phase, packet, packets }) => ({ id: unit.id, anchor, phase, packet, packets })),
  });
  const originalManifest = original.map(describe);
  if (stage.liveRecovery) await stage.verifyContract?.();
  if (stage.liveRecovery && JSON.stringify(stage.liveRecovery.slicePlan) !== JSON.stringify(originalManifest.map(slice => slice.id)))
    throw new Error("The recovered slice plan changed.");
  const frozen = await stage.run("enterprise:slice-plan", async () => {
    await writeJson(path.join(ledger, "plan.json"), originalManifest);
    return originalManifest.map(slice => slice.id);
  });
  if (JSON.stringify(frozen) !== JSON.stringify(originalManifest.map(slice => slice.id))) throw new Error("Frozen enterprise slice plan changed.");
  const prior = await reviseLegacySlices(runDir, original, planningPrompt, planningBudget);
  const estimate = adaptiveBudget && plannedGenerationBudget(originalManifest.map(slice => slice.estimatedRawTokens), budget, adaptiveBudget.settings);
  let increasedAllowance: AgentBudget | undefined;
  if (adaptiveBudget && estimate) {
    const allowance = await stage.run("enterprise:generation-budget", async () => {
      await writeJson(path.join(runDir, generationBudgetFile), estimate);
      return estimate;
    });
    const effective = await applyGenerationBudget(runDir, allowance, estimate);
    if (effective.perRunRawTokens > allowance.perRunRawTokens) increasedAllowance = effective;
    agent = adaptiveBudget.agentFor(effective);
  }
  const recordedPlan = increasedAllowance && revision?.recorded && await readPlanV2(runDir, revision.recorded);
  const { slices: planned, firstUnstarted } = revision?.recorded ?
    await usePlanV2(runDir, prior.slices, revision, revision.recorded, planningPrompt, budget) : prior;
  const slices = await reviseGenerationStepLimit(runDir, planned, planningPrompt, planningBudget);
  const coveredUnits = prior.coveredUnits;
  const manifest = slices.map(describe);
  await writeJson(path.join(ledger, "progress-plan.json"), { slices: slices.length,
    ...(checkpoint && { waves: Math.ceil(slices.length / waveSize) }) });
  const revisedPrompt = prompt + "\n\n" + await legacyPromptFragment("legacy-generation-batching-v2", stage.assets);
  const completedUnits = new Set<string>();
  const unitDeps = sliceDependencies(plan);
  const filesByUnit = new Map<string, Set<string>>(), throughCheckpoint = replay ? checkpointWave(replay) : stage.liveRecovery?.through ?? 0;
  if (throughCheckpoint > slices.length || stage.liveRecovery?.verifyRound !== undefined && throughCheckpoint !== slices.length)
    throw new Error("The recovered slice prefix is incomplete.");
  const dag = stage.scaling?.sliceScheduler === "dag";
  const batchLimit = !replay && !stage.liveRecovery && !revision?.recorded && !checkpoint && !adaptiveBudget &&
    process.env.TF4_WORKSPACE_TAKEOVER_FENCE !== "1" && stage.verifyContract && agent.runBatch && agent.batchCapacity ?
    dag ? stage.scaling!.maxParallelSlices : executionPolicy().limits.maxParallelAgentRuns : 1;
  const turnLimits = { perTurnRawTokens: budget };
  const context: DraftContext = { stage, agent, replay, runDir, target, ledger, budget, loop, plan, rules, architecture, review, checkpoint, revision, gate,
    retain, announceGate, mountRevision, revisionInstructions, npmInstructions, cachedDependencies, mount, repairInstructions, dispatchPrompt, prepareTurn, finishTurn, turn,
    slices, manifest, prior, firstUnstarted, coveredUnits, prompt, revisedPrompt, increasedAllowance, recordedPlan, throughCheckpoint, completedUnits,
    filesByUnit, unitDeps, dag, batchLimit, turnLimits };
  await generateSlices(context);
  return verifyAndRepair(context);
}
