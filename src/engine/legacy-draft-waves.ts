// Implements one wave checkpoint of the legacy draft: verification rounds and file-scoped repair turns.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import { renderPromptV2 } from "../agents/assets.ts";
import { git, writeJson } from "./fsutil.ts";
import { remainingWavePatches } from "./generation-budget.ts";
import { legacyPromptFragment } from "./legacy-prompt-fragments.ts";
import { mountLegacyRepairEvidence } from "./legacy-repair-prompt.ts";
import { fileScopedRepair, type WaveProofRepair } from "./legacy-wave-repair.ts";
import { retainVerifiedTakeoverCheckpoint, takeoverStep } from "./takeover-step.ts";
import type { DraftContext } from "./legacy-draft-context.ts";

export async function runWave(c: DraftContext, index: number) {
  const { stage, runDir, target, ledger, loop, plan, slices, revision, retain, announceGate, mountRevision, revisionInstructions, npmInstructions, mount, repairInstructions, turn, increasedAllowance, recordedPlan, completedUnits } = c;
  const checkpoint = c.checkpoint!;
  const throughSlice = index + 1;
  let lastRound = loop.maxConvertIterations - 1;
  let extended = false;
  for (let round = 0; ; round++) {
    const verify = `enterprise:wave:${throughSlice}:verify:${round}`;
    const { failures, implicated, compilation, proofRepairs, retryWindow, extraPatches } = await stage.run(verify, async () => {
      await revision?.provision();
      const candidateSha = git(target, ["rev-parse", "HEAD"]);
      announceGate(candidateSha, round);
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
      await mountLegacyRepairEvidence(input, path.join(runDir, "source"), plan, slices.slice(0, throughSlice)).catch(() => {});
      await mountRevision(input);
      await mount(input);
      const writable = await fileScopedRepair(path.join(ledger, "waves"), throughSlice, round, repair);
      const detail = JSON.stringify([...new Set(repair.failures)].slice(0, 36).map(failure => failure.slice(0, writable ? 2400 : 800)));
      const patchPrompt = await renderPromptV2("patch-from-parity-diff", {
        failures: detail, rules: await legacyPromptFragment("legacy-wave-repair-rules-v2", stage.assets, repair.family), cachedDependencies: "",
      }, stage.assets);
      return turn(label + (writable ? "-file-scoped" : ""), patchPrompt + revisionInstructions + npmInstructions + (writable ? "" : await repairInstructions()),
      "secondary", input, undefined, new Set([...writable ?? [], ...repair.implicated]), true, true, writable, recovered);
    });
  }
}
