// Generates and validates incremental candidate slices from legacy source.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cp, lstat, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { iterationDecision, repeatedFailures } from "../../modules/decision-rules/index.ts";
import { AgentStepLimitExceeded, type Agent, type AgentBudget } from "../agents/agent.ts";
import { renderPrompt, renderPromptV2 } from "../agents/assets.ts";
import { restoreWorkspaceArchive } from "../agents/workspace-transfer.ts";
import type { BuildDiagnostic } from "../checks/build-diagnostics.ts";
import { mavenCacheCatalog } from "../checks/maven-cache.ts";
import { npmCacheCatalog } from "../checks/npm-cache.ts";
import type { ArchitectureContract } from "../project/architecture.ts";
import { changedPaths, git, removeTree, writeJson } from "./fsutil.ts";
import { applyGenerationBudget, generationBudgetFile, plannedGenerationBudget, remainingWavePatches, type generationBudgetSettings } from "./generation-budget.ts";
import { readPlanV2, usePlanV2 } from "./legacy-plan-v2.ts";
import { legacyPromptFragment, legacyRepairScope } from "./legacy-prompt-fragments.ts";
import { reviseLegacySlices } from "./legacy-slice-revision.ts";
import { reviseGenerationStepLimit } from "./legacy-step-revision.ts";
import { copyCitedLegacyFiles, inspectDraft, publishSliceWorkspace, sliceCommitPaths, sparseSliceWorkspace } from "./legacy-slice-workspace.ts";
import { readSliceCommit } from "./legacy-slice-receipt.ts";
import { legacySlices, type SlicePlan } from "./legacy-slices.ts";
import { appendCompileChecklist } from "./legacy-repair-prompt.ts";
import { fileScopedRepair, type WaveProofRepair } from "./legacy-wave-repair.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import type { readNfrRevision, resolveNfrRevision } from "./nfr-contract-revision.ts";
import type { retainCandidate } from "./publish-target.ts";
import { checkpointSlice, checkpointWave, replayableDraft, type DraftReplay } from "./takeover-replay.ts";
import { retainVerifiedTakeoverCheckpoint, takeoverStep, type RecoveredTakeover } from "./takeover-step.ts";
import type { Stage } from "./types.ts";
const waveSize = 8;
type Wave = { throughSlice: number; round: number; candidateSha: string; completedUnits: ReadonlySet<string> };
type DraftStage = Pick<Stage, "run" | "assets"> & Partial<Pick<Stage, "esb">> &
  { retainCandidate?: (step: string, sha: string) => ReturnType<typeof retainCandidate> };
export const generateLegacyDraft = replayableDraft(draftAttempt);
async function draftAttempt(replay: DraftReplay | undefined, stage: DraftStage, agent: Agent, runDir: string, plan: SlicePlan, rules: LockedNfrRules,
  gate: (round: number, buildDir: string, canMutate: (action: string) => boolean) =>
    Promise<{ failures: string[]; patchable: boolean; allowParityPending?: boolean; candidateSha?: string }>,
  loop: { maxConvertIterations: number; stagnationWindow?: number }, budget: number, architecture?: ArchitectureContract,
  review?: (round: number) => Promise<(action: string) => boolean>,
  adaptiveBudget?: { settings: z.infer<typeof generationBudgetSettings>; agentFor: (budget: AgentBudget) => Agent },
  checkpoint?: (wave: Wave) => Promise<{ failures: string[]; implicated?: string[]; compilation?: BuildDiagnostic[]; proofRepairs?: WaveProofRepair[] }>,
  revision?: ReturnType<typeof resolveNfrRevision> & { provision: () => Promise<void>;
    recorded?: NonNullable<Awaited<ReturnType<typeof readNfrRevision>>> }) {
  const target = path.join(runDir, "target"), drafts = path.join(runDir, "enterprise-drafts");
  const retain = (step: string, sha: string) => stage.retainCandidate?.(replay ? `${step}-replay-${replay.requestId}` : step, sha);
  const splitBudget = adaptiveBudget && "perTurnRawCeiling" in adaptiveBudget.settings ? adaptiveBudget.settings.perTurnRawCeiling : undefined;
  async function mountRevision(input: string) {
    if (!revision) return;
    await writeFile(path.join(input, "contract", "nfr-revision.json"), JSON.stringify(revision.packet));
  }
  const revisionInstructions = revision ?
    "\n" + await legacyPromptFragment("legacy-revision-v2", stage.assets) : "";
  async function turn(label: string, prompt: string, modelSlot: "primary" | "secondary", input?: string, id?: string,
    related?: ReadonlySet<string>, wavePatch: boolean | "compile-only" = false, focused = false, writable?: string[], recovered?: RecoveredTakeover) {
    if (wavePatch === "compile-only") prompt = await appendCompileChecklist(prompt, stage.assets);
    const base = git(target, ["rev-parse", "HEAD"]);
    await mkdir(drafts, { recursive: true });
    const draft = await mkdtemp(path.join(drafts, `${label}-`));
    const context = input && writable ? path.join(input, "candidate") : undefined;
    const fileScope = context && writable ? { paths: new Set(writable), context } : undefined;
    if (context) await mkdir(context);
    const scope = related && await sparseSliceWorkspace(target, draft, related, wavePatch, fileScope);
    if (wavePatch && scope) {
      prompt += await legacyRepairScope(stage.assets, [...scope.selected], wavePatch === "compile-only" || Boolean(fileScope),
        fileScope ? writable : undefined);
    }
    if (!scope) for (const name of ["backend", "web"]) {
      const from = path.join(target, name);
      if (await lstat(from).catch(() => undefined)) {
        await inspectDraft(from, name);
        await cp(from, path.join(draft, name), { recursive: true });
      }
    }
    if (recovered) await restoreWorkspaceArchive(draft, recovered.archive, recovered.sha256);
    const result = !recovered && await agent.run({ label, cwd: draft, prompt, modelSlot,
      ...(input && { inputs: { contract: path.join(input, "contract"), legacy: path.join(input, "legacy"),
        ...(context && { candidate: context }) } }) },
    { perTurnRawTokens: budget }).catch(error => {
      if (!focused || !(error instanceof AgentStepLimitExceeded)) throw error;
    });
    if (!result && !recovered) return base;
    const { usage, stoppedForBudget, stoppedForStepLimit } = result || {};
    if (stoppedForBudget || usage && (usage.rawTokens > (splitBudget ?? budget) ||
        (splitBudget !== undefined && usage.rawTokens - (usage.cachedInputTokens ?? 0) > budget)))
      throw new Error(`Turn ${label} exceeded its token budget.`);
    if (stoppedForStepLimit) {
      if (focused) return base;
      throw new Error(`Turn ${label} exceeded its step limit.`);
    }
    const sources = await inspectDraft(draft);
    if (id) {
      let changed = false;
      for (const file of sources) {
        const old = await readFile(path.join(target, file)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
          return undefined;
        });
        if (!old || !old.equals(await readFile(path.join(draft, file)))) { changed = true; break; }
      }
      if (!changed) throw new Error(`Turn ${label} did not generate or modify any source files.`);
    }
    if (git(target, ["rev-parse", "HEAD"]) !== base) throw new Error("The enterprise draft base changed unexpectedly.");
    const stagePaths: string[] = [];
    if (scope) {
      if (fileScope && changedPaths(target).length) throw new Error("Cannot publish a file-scoped repair onto a dirty candidate.");
      await publishSliceWorkspace(draft, target, scope);
      if (writable) stagePaths.push(...writable);
      else for (const name of ["backend", "web"]) if (await lstat(path.join(target, name)).catch(() => undefined)) stagePaths.push(name);
    } else for (const name of ["backend", "web"]) {
      const output = path.join(draft, name);
      const folder = path.join(target, name);
      if (await lstat(folder).catch(() => undefined) || await lstat(output).catch(() => undefined)) stagePaths.push(name);
      await removeTree(folder);
      if (await lstat(output).catch(() => undefined)) await cp(output, folder, { recursive: true });
    }
    if (stagePaths.length) git(target, ["add", "-A", "--", ...stagePaths]);
    if (fileScope && git(target, ["diff", "--cached", "--no-renames", "--name-only", "-z"]).split("\0")
      .some(file => file && !fileScope.paths.has(file))) throw new Error("File-scoped commit exceeds its allowlist.");
    if (!id && !git(target, ["diff", "--cached", "--name-only"])) return base;
    git(target, ["commit", "--quiet", "-m", `tf4: ${label}`, ...(id ? ["-m", JSON.stringify(recovered ? { id, recoveredByTakeover: true } : { id, usage })] : [])]);
    return git(target, ["rev-parse", "HEAD"]);
  }
  const mavenCache = process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE;
  const cachedDependencies = mavenCache ? await mavenCacheCatalog(mavenCache) : "";
  const npmCache = process.env.TF4_VERIFY_NPM_OFFLINE_CACHE;
  const cachedNpm = npmCache ? await npmCacheCatalog(npmCache) : "", npmInstructions = cachedNpm ?
    "\n" + await legacyPromptFragment("legacy-npm-catalog", stage.assets) : "";
  async function dispatchPrompt(name: string, data: object = {}) {
    const rendered = await renderPromptV2(name, { ...data, cachedDependencies }, stage.assets);
    if (!cachedDependencies || rendered.includes(cachedDependencies)) return rendered;
    return rendered + "\n\n" + await renderPrompt("offline-dependencies", { cachedDependencies }, stage.assets);
  }
  const planningPrompt = await renderPromptV2("generate-slice", { cachedDependencies: "" }, stage.assets);
  const prompt = cachedDependencies ? planningPrompt +
    "\n\n" + await legacyPromptFragment("legacy-maven-plan", stage.assets) : planningPrompt;
  const original = await legacySlices(runDir, plan, rules, architecture, planningPrompt, budget);
  const ledger = path.join(runDir, "inventory", "generation-slices");
  const describe = ({ id, estimatedRawTokens, input }: typeof original[number]) => ({
    id, estimatedRawTokens, packets: input.work.map(({ unit, anchor, phase, packet, packets }) => ({ id: unit.id, anchor, phase, packet, packets })),
  });
  const originalManifest = original.map(describe);
  const frozen = await stage.run("enterprise:slice-plan", async () => {
    await writeJson(path.join(ledger, "plan.json"), originalManifest);
    return originalManifest.map(slice => slice.id);
  });
  if (JSON.stringify(frozen) !== JSON.stringify(originalManifest.map(slice => slice.id))) throw new Error("Frozen enterprise slice plan changed.");
  const prior = await reviseLegacySlices(runDir, original, planningPrompt, budget);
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
  const slices = await reviseGenerationStepLimit(runDir, planned, planningPrompt, budget);
  const coveredUnits = prior.coveredUnits;
  const manifest = slices.map(describe);
  await writeJson(path.join(ledger, "progress-plan.json"), { slices: slices.length,
    ...(checkpoint && { waves: Math.ceil(slices.length / waveSize) }) });
  const revisedPrompt = prompt + "\n\n" + await legacyPromptFragment("legacy-generation-batching-v2", stage.assets);
  const completedUnits = new Set<string>();
  const unitDeps = new Map(plan.units.map(unit => [unit.id, unit.dependsOn]));
  const filesByUnit = new Map<string, Set<string>>(), throughCheckpoint = replay ? checkpointWave(replay) : 0;
  for (const [index, slice] of slices.entries()) {
    if (index + 1 === prior.firstUnstarted) for (const unit of coveredUnits) completedUnits.add(unit);
    const label = `enterprise-generate-${index + 1}`;
    const related = new Set<string>();
    for (const packet of slice.input.work) {
      for (const id of [packet.unit.id, ...unitDeps.get(packet.unit.id) ?? []])
        for (const file of filesByUnit.get(id) ?? []) related.add(file);
      const entry = packet.entryPoint;
      if (entry && "java" in entry) { related.add(entry.java.file); related.add(entry.api.file); }
      else if (entry) {
        related.add(entry.file);
        for (const api of entry.requiredApi) related.add(api.file);
      }
    }
    const commit = index < throughCheckpoint ? await checkpointSlice(ledger, index + 1, slice.id) :
      await takeoverStep(stage, runDir, `enterprise:generate:${index + 1}`, async recovered => {
      await revision?.provision();
      if (changedPaths(target).length) throw new Error("Cannot dispatch a slice onto a dirty candidate.");
      const input = path.join(runDir, "enterprise-context", slice.id);
      const head = git(target, ["rev-parse", "HEAD"]);
      let commit: string;
      if (readSliceCommit(target, head)?.id === slice.id) commit = head;
      else {
        await removeTree(input);
        await mkdir(path.join(input, "contract"), { recursive: true });
        await mkdir(path.join(input, "legacy"));
        await writeFile(path.join(input, "contract", "units.json"), JSON.stringify(
          revision ? { ...slice.input, rules: revision.rules } : slice.input));
        await mountRevision(input);
        if (cachedDependencies) await writeFile(path.join(input, "contract", "maven-catalog.txt"), cachedDependencies);
        if (cachedNpm) await writeFile(path.join(input, "contract", "npm-catalog.txt"), cachedNpm);
        await copyCitedLegacyFiles(path.join(runDir, "source"), path.join(input, "legacy"),
          new Set(slice.input.work.flatMap(packet => packet.context.map(citation => citation.path))));
        commit = await turn(label, (index + 1 >= firstUnstarted ? revisedPrompt : prompt) + revisionInstructions + npmInstructions,
          "primary", input, slice.id, related, false, false, undefined, recovered);
      }
      const completed = readSliceCommit(target, commit);
      if (!completed || completed.id !== slice.id) throw new Error("Generated slice commit did not match the frozen plan.");
      await writeJson(path.join(ledger, `${index + 1}.json`), { ...manifest[index], status: "generated", commit, ...completed });
      return commit;
    });
    const produced = sliceCommitPaths(target, commit);
    for (const packet of slice.input.work) {
      const files = filesByUnit.get(packet.unit.id) ?? new Set<string>();
      for (const file of produced) files.add(file);
      filesByUnit.set(packet.unit.id, files);
      if (packet.packet === packet.packets) completedUnits.add(packet.unit.id);
    }
    if (checkpoint && index >= throughCheckpoint && ((index + 1) % waveSize === 0 || index + 1 === slices.length)) {
      const throughSlice = index + 1;
      let lastRound = loop.maxConvertIterations - 1;
      let extended = false;
      for (let round = 0; ; round++) {
        const verify = `enterprise:wave:${throughSlice}:verify:${round}`;
        const { failures, implicated, compilation, proofRepairs, retryWindow, extraPatches } = await stage.run(verify, async () => {
          await revision?.provision();
          const candidateSha = git(target, ["rev-parse", "HEAD"]);
          const frozenCandidate = await retain(`wave-${throughSlice}-verify-${round}`, candidateSha);
          const receipt = path.join(ledger, "waves", `${throughSlice}-${round}.json`);
          const prior = round === lastRound ? await readFile(receipt, "utf8").then(JSON.parse, error => {
            if (error.code !== "ENOENT") throw error;
          }) : undefined;
          const verdict = await checkpoint({ throughSlice, round, candidateSha, completedUnits });
          const retryWindow = prior?.candidateSha === candidateSha && prior.failures?.length > 0 && loop.maxConvertIterations > 1;
          const extraPatches = verdict.failures.length && !retryWindow && !extended && round === lastRound && increasedAllowance && recordedPlan ?
            await remainingWavePatches(runDir, increasedAllowance, recordedPlan.projectedRawTokens - recordedPlan.spent) : 0;
          await writeJson(receipt, { throughSlice, round, candidateSha, ...verdict, retryWindow, extraPatches, frozenCandidate });
          return retainVerifiedTakeoverCheckpoint(runDir, verify, candidateSha, { ...verdict, retryWindow, extraPatches });
        });
        if (!failures.length) break;
        if (retryWindow) lastRound = round + loop.maxConvertIterations - 1;
        if (extraPatches) { lastRound += extraPatches; extended = true; }
        if (round >= lastRound) throw new Error(`Wave through slice ${throughSlice} failed its build or static gates.`);
        const repairs: WaveProofRepair[] = !compilation?.length && proofRepairs?.length ? proofRepairs :
          [{ family: "", failures, implicated: implicated ?? [] }];
        for (const repair of repairs) await takeoverStep(stage, runDir, `enterprise:wave:${throughSlice}:patch:${round}${repair.family ? ":" + repair.family : ""}`, async recovered => {
          await revision?.provision();
          const label = `enterprise-wave-${throughSlice}-patch-${round}`;
          if (compilation?.length) return turn(label + "-compile-only",
            await legacyPromptFragment("legacy-compile-repair", stage.assets, JSON.stringify(compilation.map(row => row.message))),
            "secondary", undefined, undefined, new Set(compilation.map(row => row.file)), "compile-only", false, undefined, recovered);
          const input = await mkdtemp(path.join(runDir, `${label}-`));
          await mkdir(path.join(input, "contract"));
          await mkdir(path.join(input, "legacy"));
          await mountRevision(input);
          if (cachedDependencies) await writeFile(path.join(input, "contract", "maven-catalog.txt"), cachedDependencies);
          if (cachedNpm) await writeFile(path.join(input, "contract", "npm-catalog.txt"), cachedNpm);
          const writable = await fileScopedRepair(path.join(ledger, "waves"), throughSlice, round, repair);
          const detail = JSON.stringify([...new Set(repair.failures)].slice(0, 36).map(failure => failure.slice(0, writable ? 2400 : 800)));
          const patchPrompt = await renderPromptV2("patch-from-parity-diff", {
            failures: detail, rules: await legacyPromptFragment("legacy-wave-repair-rules-v2", stage.assets, repair.family), cachedDependencies: "",
          }, stage.assets);
          return turn(label + (writable ? "-file-scoped" : ""), patchPrompt + revisionInstructions + npmInstructions + (cachedDependencies && !writable ?
            "\n" + await legacyPromptFragment("legacy-maven-repair", stage.assets) : ""),
          "secondary", input, undefined, new Set([...writable ?? [], ...repair.implicated]), true, !!repair.family, writable, recovered);
        });
      }
    }
  }
  let repeated: ReturnType<typeof repeatedFailures> | undefined;
  for (let round = 0; round < loop.maxConvertIterations; round++) {
    const canMutate = review ? await review(round) : () => false;
    const verdict = await stage.run(`enterprise:verify:${round}`, async () => {
      await revision?.provision();
      const head = git(target, ["rev-parse", "HEAD"]), frozenCandidate = await retain(`verify-${round}`, head);
      return retainVerifiedTakeoverCheckpoint(runDir, `enterprise:verify:${round}`, head, { ...await gate(round, target, canMutate), ...(frozenCandidate && { frozenCandidate }) });
    });
    repeated = repeatedFailures(verdict.failures, repeated);
    const next = await iterationDecision({ iteration: round + 1, passed: !verdict.failures.length,
      maxIterations: loop.maxConvertIterations, repeatedRounds: repeated.rounds, stagnationWindow: loop.stagnationWindow ?? 0 });
    if (next !== "retry" || !verdict.patchable) return verdict;
    await takeoverStep(stage, runDir, `enterprise:patch:${round}`, async recovered => {
      await revision?.provision();
      const input = (revision || cachedNpm) && await mkdtemp(path.join(runDir, "enterprise-patch-context-"));
      if (input) {
        await mkdir(path.join(input, "contract"));
        await mkdir(path.join(input, "legacy"));
        await mountRevision(input);
        if (cachedNpm) await writeFile(path.join(input, "contract", "npm-catalog.txt"), cachedNpm);
      }
      return turn(`enterprise-patch-${round}`, await dispatchPrompt("patch-from-parity-diff", {
        failures: JSON.stringify(verdict.failures), rules: JSON.stringify({ nfr: revision?.rules ?? rules, architecture }),
      }) + revisionInstructions + npmInstructions, "secondary", input || undefined, undefined, undefined, false, false, undefined, recovered);
    });
  }
  throw new Error("No enterprise verification rounds configured.");
}
