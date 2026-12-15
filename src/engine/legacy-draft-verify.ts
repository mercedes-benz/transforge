// Implements the final verification and repair rounds of the legacy draft.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { iterationDecision, repeatedFailures } from "../../modules/decision-rules/index.ts";
import { git } from "./fsutil.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";
import { creatableFile, trackedSlicePaths } from "./legacy-slice-workspace.ts";
import { touchesWebPackage, webTemplateInstructions } from "./legacy-web-template.ts";
import { entryHandler } from "./legacy-entry-points.ts";
import { batchedRepair } from "./legacy-batched-repair.ts";
import { mountLegacyRepairEvidence, repairEvidenceInstructions } from "./legacy-repair-prompt.ts";
import { retainVerifiedTakeoverCheckpoint, takeoverStep } from "./takeover-step.ts";
import { repairLayoutInstructions } from "./legacy-layout-inputs.ts";
import type { DraftContext } from "./legacy-draft-context.ts";

export async function verifyAndRepair(c: DraftContext) {
  const { stage, agent, runDir, target, loop, plan, rules, architecture, review, revision, gate, retain, announceGate, mountRevision, revisionInstructions, npmInstructions, mount, dispatchPrompt, prepareTurn, finishTurn, turn, slices, batchLimit, turnLimits } = c;
  let repeated: ReturnType<typeof repeatedFailures> | undefined;
  for (const failures of stage.liveRecovery?.priorFailures ?? []) repeated = repeatedFailures(failures, repeated);
  for (let round = stage.liveRecovery?.verifyRound ?? 0; round < loop.maxConvertIterations; round++) {
    const canMutate = review ? await review(round) : () => false;
    const verdict = await stage.run(`enterprise:verify:${round}`, async () => {
      await revision?.provision();
      const head = git(target, ["rev-parse", "HEAD"]), frozenCandidate = await retain(`verify-${round}`, head);
      announceGate(head, round);
      return retainVerifiedTakeoverCheckpoint(runDir, `enterprise:verify:${round}`, head, { ...await gate(round, target, canMutate), ...(frozenCandidate && { frozenCandidate }) });
    });
    repeated = repeatedFailures(verdict.failures, repeated);
    const next = await iterationDecision({ iteration: round + 1, passed: !verdict.failures.length,
      maxIterations: loop.maxConvertIterations, repeatedRounds: repeated.rounds, stagnationWindow: loop.stagnationWindow ?? 0 });
    if (next !== "retry" || !verdict.patchable || verdict.verificationBlocked) return verdict;
    if (await batchedRepair({ stage, runDir, target, plan, agent, round, turnLimits, batchLimit, verdict, prepareTurn, finishTurn, suffix: revisionInstructions + npmInstructions,
      prompt: failures => dispatchPrompt("patch-from-parity-diff", { failures: JSON.stringify(failures), rules: JSON.stringify({ nfr: revision?.rules ?? rules, architecture }) }),
      mount: async input => { await mountRevision(input); await mount(input, false); }, provision: () => revision?.provision() })) continue;
    await takeoverStep(stage, runDir, `enterprise:patch:${round}`, async recovered => {
      await revision?.provision();
      const input = await mkdtemp(path.join(runDir, "enterprise-patch-context-"));
      if (verdict.compilation?.length) {
        const files = new Set(verdict.compilation.map(row => row.file));
        await Promise.all(["contract", "legacy"].map(name => mkdir(path.join(input, name))));
        await mountRevision(input).then(() => mount(input));
        const prompt = await legacyPromptFragment("legacy-compile-repair", stage.assets,
          JSON.stringify(verdict.compilation.map(row => row.message)));
        return turn(`enterprise-patch-${round}`, prompt + revisionInstructions + await webTemplateInstructions(input, stage.assets, touchesWebPackage(verdict.compilation)), "secondary",
          input, undefined, files, "compile-only", false, [...files], recovered);
      }
      if (verdict.diagnostics?.length) {
        const tracked = new Set([...trackedSlicePaths(target), ...plan.entryPoints.actions.flatMap(a => [entryHandler(a).file, a.api.file]), ...plan.entryPoints.screens.map(s => s.file)]);
        const diagnostics = verdict.diagnostics.filter(row => tracked.has(row.file) || creatableFile(target, row.file)).slice(0, 16);
        if (diagnostics.length) {
          const files = new Set(diagnostics.map(row => row.file));
          await Promise.all(["contract", "legacy"].map(name => mkdir(path.join(input, name))));
          await mountRevision(input).then(() => mount(input));
          const prompt = await legacyPromptFragment("legacy-verifier-repair", stage.assets, JSON.stringify(diagnostics));
          return turn(`enterprise-patch-${round}`, prompt + revisionInstructions + await repairLayoutInstructions(runDir, input, diagnostics, stage.assets) +
            await webTemplateInstructions(input, stage.assets, touchesWebPackage(diagnostics)), "secondary",
            input, undefined, files, "diagnostics-only", false, [...files], recovered);
        }
      }
      await mountLegacyRepairEvidence(input, path.join(runDir, "source"), plan, slices);
      await mountRevision(input);
      await mount(input, false);
      return turn(`enterprise-patch-${round}`, await dispatchPrompt("patch-from-parity-diff", {
        failures: JSON.stringify(verdict.failures), rules: JSON.stringify({ nfr: revision?.rules ?? rules, architecture }),
      }) + repairEvidenceInstructions + revisionInstructions + npmInstructions, "secondary", input, undefined, undefined, false, false, undefined, recovered);
    });
  }
  throw new Error("No enterprise verification rounds configured.");
}
