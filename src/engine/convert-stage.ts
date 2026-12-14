// Implements convert stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { appendFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { iterationDecision, repeatedFailures } from "../../modules/decision-rules/index.ts";
import type { Agent } from "../agents/agent.ts";
import { lookAndFeel } from "../blocks/look-and-feel.ts";
import { checkAssetPolicy } from "../checks/assets.ts";
import { checkModuleLines } from "../checks/module-lines.ts";
import { executionPolicy } from "../config/env.ts";
import { loadConversionRules } from "../playbook/schema.ts";
import { projectPlaybooks } from "../playbook/locations.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import { changedPaths, git, mountReadOnly, withinScopes } from "./fsutil.ts";
import { checkBusinessSlice, type BusinessSlice } from "./business-parity.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { convertPrompt } from "./prompts.ts";
import { generatedTargetFingerprint } from "./provenance.ts";
import { remoteTarget } from "./publish-target.ts";
import type { SalvageSummary, Stage } from "./types.ts";
import type { BrowserBlocks, Feedback } from "../blocks/browser.ts";

/** Describes convert Outcome. */
export interface ConvertOutcome { slice: string; iterations: number; commit: string; scores: Record<string, number> }

/** Convert each slice in order on its own branch; a failed validation loops back with the failure report. */
export async function convertStage(stage: Stage, resolved: ResolvedProject, runDir: string, runId: string, agent: Agent, salvage: SalvageSummary, blocks: BrowserBlocks, referencesDir: string | undefined, playbookFile: string,
  business?: { session: string; minSsim: number; slices: BusinessSlice[] }, nfrRules?: LockedNfrRules): Promise<ConvertOutcome[]> {
  const { playbook } = resolved;
  const { moduleLineLimit } = playbook.convert;
  const target = path.join(runDir, "target");
  const pinned = playbook.validate.scenarios.flatMap(item => item.composite?.reference ?? []);
  const references = pinned.length ? path.join(runDir, "references") : undefined;
  if (references) await stage.run("convert:references", async () => {
    if (!referencesDir) throw new Error("Pass --references-dir for this playbook's pinned visual references.");
    await mkdir(references, { recursive: true });
    for (const spec of pinned) {
      const source = path.join(referencesDir, spec.file);
      if (!(await lstat(source)).isFile()) throw new Error(`Not a regular reference file: ${spec.file}`);
      const contents = await readFile(source);
      if (createHash("sha256").update(contents).digest("hex") !== spec.sha256) throw new Error(`SHA-256 mismatch for reference ${spec.file}.`);
      await writeFile(path.join(references, spec.file), contents);
    }
    return true;
  });
  const outcomes: ConvertOutcome[] = [];
  const template = playbook.convert.slices[0]!;
  const slices = business ? business.slices.map(item => ({ ...template, id: item.id })) : playbook.convert.slices;
  const rounds: Awaited<ReturnType<typeof checkBusinessSlice>>[] = [];
  const maxIterations = Math.min(playbook.loop.maxConvertIterations, executionPolicy().limits.conversionIterations);
  for (const slice of slices) {
    const branch = `tf4/${runId}/${slice.id}`;
    await stage.run(`convert:${slice.id}:branch`, async () => { git(target, ["checkout", "-B", branch]); return branch; });
    let failures: string[] = [];
    let advisory: string[] = [];
    let done = false;
    let repeated: ReturnType<typeof repeatedFailures> | undefined;
    const decide = (iteration: number, ok: boolean, rounds: number) => iterationDecision({
      iteration: iteration + 1, passed: ok, maxIterations,
      repeatedRounds: rounds, stagnationWindow: playbook.loop.stagnationWindow ?? 0,
    });
    for (let iteration = 0; ; iteration++) {
      await stage.run(`convert:${slice.id}:agent:${iteration}`, async () => {
        await mountReadOnly(path.join(runDir, "salvaged"), path.join(target, "salvaged"));
        await appendFile(path.join(target, ".git", "info", "exclude"), "\nsalvaged/\n");
        const summaries = slice.consumes.map(id => salvage.summaries[id] ?? `- ${id}: (missing)`);
        const rules = await loadConversionRules(playbookFile.startsWith("tf4-catalog:") ?
          path.join(projectPlaybooks, "catalog.yaml") : playbookFile, slice.ruleFiles ?? []);
        if (nfrRules?.length) rules.push(`Locked non-functional requirements:\n${JSON.stringify(nfrRules, null, 2)}`);
        if (business) rules.push(`Implement only cited inventory slice ${slice.id}. Required screen contracts: ${JSON.stringify(business.slices.find(item => item.id === slice.id)?.screens)}`);
        await agent.run({ label: `convert-${slice.id}-${iteration}`, cwd: target,
          prompt: await convertPrompt(slice, summaries, failures, advisory, rules, moduleLineLimit, stage.assets, playbook.targetStack) }, { perTurnRawTokens: 0 });
        return true;
      });
      const validation = await stage.run(`convert:${slice.id}:validate:${iteration}`, async () => {
        const problems: string[] = [];
        const changed = changedPaths(target);
        const outside = changed.filter(file => !withinScopes(file, slice.writeScopes));
        if (outside.length) problems.push(`Files outside the slice's write scopes (${slice.writeScopes.join(", ")}): ${outside.slice(0, 8).join(", ")}.`);
        if (moduleLineLimit !== undefined) problems.push(...await checkModuleLines(target, slice.writeScopes, moduleLineLimit));
        problems.push(...await checkAssetPolicy(target, resolved.assetPolicy, new Set(salvage.mediaHashes), ["salvaged"]));
        const validationDir = path.join(runDir, "validation");
        const verdict = await blocks.validate({ label: `validate-${slice.id}-${iteration}`, buildDir: target, salvagedDir: path.join(runDir, "salvaged"), references, validate: playbook.validate, scenarioIds: slice.scenarios, outDir: validationDir });
        problems.push(...verdict.failures);
        if (!verdict.passed && !verdict.failures.length) problems.push("The validator block reported failure without details.");
        if (!business && stage.options?.modes.sameLookAndFeel && slice === slices.at(-1) && !problems.length) {
          const visual = await lookAndFeel({ runsRoot: stage.deps.runsDir, runDir, legacy: stage.options.oldApplicationUrl,
            validate: playbook.validate, buildDir: target, assets: stage.assets }).catch(() => ({ passed: false }));
          if (!visual.passed) problems.push("The final candidate failed the baseline look-and-feel gate.");
        }
        const parity = [];
        if (business && !problems.length) {
          for (const sliceToCheck of business.slices.slice(0, slices.indexOf(slice) + 1))
            parity.push(...await checkBusinessSlice({ slice: sliceToCheck, session: business.session, runsRoot: stage.deps.runsDir,
              runDir, validate: playbook.validate, minSsim: business.minSsim }));
          for (const check of parity.filter(check => !check.passed))
            problems.push(`${check.id}: browser parity failed${"ssim" in check ? ` (SSIM ${check.ssim.toFixed(4)}, DOM ${check.dom.toFixed(4)}, text/input match ${check.io})` : ""}.`);
        }
        const result = { scores: Object.fromEntries(Object.entries(verdict.perScenario).flatMap(([id, item]) => item.score === undefined ? [] : [[id, item.score]])), verdict };
        const ok = problems.length === 0;
        const next = await decide(iteration, ok, repeatedFailures(problems.slice(0, 12), repeated).rounds);
        const fingerprint = !ok && next !== "retry" && stage.deps.repo
          ? await generatedTargetFingerprint(target).catch(() => undefined) : undefined;
        return { ok, next, fingerprint, failures: problems.slice(0, 12), scores: {
          ...result.scores, ...Object.fromEntries(parity.flatMap(check => "ssim" in check ? [[check.id, check.ssim]] : [])),
        }, compositeScore: result.verdict.compositeScore, parity };
      });
      if (business) {
        rounds.push(validation.parity ?? []);
        await writeFile(path.join(runDir, "parity.json"), JSON.stringify({
          status: validation.ok && slice === slices.at(-1) ? "passed" : validation.ok ? "running" : "failed", rounds,
        }, null, 2));
      }
      failures = validation.failures;
      repeated = repeatedFailures(failures, repeated);
      const next = validation.next ?? await decide(iteration, validation.ok, repeated.rounds);
      advisory = [];
      const control = playbook.validate.control;
      if (control && next === "retry") {
        const feedback = await stage.run(`convert:${slice.id}:control:${iteration}`, async (): Promise<Feedback[]> => blocks.control({ label: `control-${slice.id}-${iteration}`, buildDir: target, salvagedDir: path.join(runDir, "salvaged"),
          references, validate: playbook.validate, scenarioIds: slice.scenarios, outDir: path.join(runDir, "validation"), control }));
        advisory = feedback.slice(0, 10).map(item => `${item.issue} (observed: ${JSON.stringify(item.evidence.observed ?? {}).slice(0, 200)}; screenshot ${item.evidence.screenshot ?? "n/a"}) Suggestion: ${item.suggestion}`);
      }
      if (next === "passed") {
        done = true;
        const commit = await stage.run(`convert:${slice.id}:commit`, async () => {
          git(target, ["add", "-A"]);
          git(target, ["commit", "--allow-empty", "-m", `tf4: slice ${slice.id}`]);
          if (!remoteTarget(resolved.project.target.repo))
            git(target, ["push", "--quiet", "--force", "origin", branch]);
          return git(target, ["rev-parse", "HEAD"]);
        });
        outcomes.push({ slice: slice.id, iterations: iteration + 1, commit, scores: validation.scores });
      }
      if (next !== "retry") {
        if (next === "stagnated") throw new Error(`Slice ${slice.id} stagnated after ${iteration + 1} iterations: ${failures.join(" ")}`);
        break;
      }
    }
    if (!done) throw new Error(`Slice ${slice.id} did not pass validation after ${maxIterations} iterations: ${failures.join(" ")}`);
  }
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, "convert-outcomes.json"), JSON.stringify(outcomes, null, 2));
  return outcomes;
}
