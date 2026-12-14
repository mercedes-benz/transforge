// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { twinPromotionDecision } from "../../modules/decision-rules/index.ts";
import type { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import type { ReceiptAsset } from "../agents/assets.ts";
import type { Esb } from "../esb/index.ts";
import { approvedFormSecret } from "../project/legacy-auth.ts";
import { git, writeJson } from "./fsutil.ts";
import { offloadArchitecture, writeArchitecture } from "./twin-architecture.ts";
import { checkTwinContract } from "./twin-contract.ts";
import type { verifyGoldenMaster } from "./golden-master-verifier.ts";
import { documentTwin } from "./twin-evidence.ts";
import type { TwinCandidate as Candidate, TwinCandidateDriver, TwinGenerationArgs } from "./twin-generation.ts";
import type { loadTwinProject } from "./twin-project.ts";
import type { presentArchitecture } from "./twin-architecture-presentation.ts";
import type { TwinStateTracker } from "./twin-run-state.ts";
import { recordedFailedChecks, repairChecks, TwinCandidateDeployFailure, type TwinIterationOutcome } from "./twin-task-plan.ts";

export async function evaluateTwinCandidate(options: {
  esb: Esb; args: TwinGenerationArgs; runsRoot: string; runDir: string; source: string; targetRoot: string;
  project: Awaited<ReturnType<typeof loadTwinProject>>; playbook: Awaited<ReturnType<typeof loadTwinPlaybook>>;
  driver?: TwinCandidateDriver; fallbackCompile?: TwinCandidateDriver["compile"]; assets?: ReceiptAsset[];
  previous?: string; unavailable?: string; commit: string; iteration?: number; tracker: TwinStateTracker;
  status(state: string, extra?: object): Promise<void>;
  offline?(): ReturnType<typeof verifyGoldenMaster>;
  present(side: "baseline" | "candidate", suffix?: string): ReturnType<typeof presentArchitecture> | undefined;
}): Promise<TwinIterationOutcome> {
  const { esb, args, runsRoot, runDir, source, targetRoot, project, playbook, driver, fallbackCompile, assets,
    previous, unavailable, commit, iteration, tracker, status, present, offline } = options;
  const step = <T>(name: string, work: () => Promise<T>) => esb.step(iteration ? `${name}-iteration-${iteration}` : name, work);
  const validationSource = previous ? path.join(runsRoot, previous, "source") : source;
  const secretName = !unavailable && project.legacyAuth ? approvedFormSecret(project, process.env) : undefined;
  if (!unavailable && project.legacyAuth && !secretName) throw new Error("The legacy form credential binding is not approved.");
  const candidate: Candidate = { ...args, assets, runDir, targetRoot, sourceRoot: path.join(validationSource, project.sourceRoot), commit,
    runtimeContract: project.runtimeContract,
    ...(secretName && project.oldApplicationUrl && {
      legacyForm: { url: project.oldApplicationUrl, secretName },
    }) };
  const gate = (name: Parameters<TwinStateTracker["gate"]>[0], result: Parameters<TwinStateTracker["gate"]>[1]) =>
    tracker.gate(name, result, iteration ?? 1, commit);
  const blocked = unavailable ? { status: "blocked", reason: `legacy runtime unavailable (${unavailable})`, passed: false } : undefined;
  const targetOnlyReceipt = (targetBrowser: string) => writeJson(path.join(runDir, "receipts", "target-only.json"), {
    commit, targetBrowser, legacyBrowser: blocked, parity: blocked, promotion: blocked,
    legacyReadiness: { skipped: true, reason: blocked?.reason }, legacyRoles: { skipped: true, reason: blocked?.reason },
  });
  const recordOffline = async () => {
    if (!offline) return;
    const verdict = await offline();
    await writeJson(path.join(runDir, "receipts", iteration ? `golden-master-verification-${iteration}.json` : "golden-master-verification.json"),
      { version: 1, commit, ...verdict });
    return verdict;
  };
  if (blocked) await step("twin:legacy-unavailable", async () => {
    await writeJson(path.join(runDir, "parity.json"), { ...blocked, rounds: [[
      { id: "legacy-browser", ...blocked }, { id: "legacy-vs-target", ...blocked },
    ]] });
    await targetOnlyReceipt("not-run");
    return blocked;
  });
  const compile = driver?.compile ?? fallbackCompile;
  const recordArchitecture = async () => {
    await step("twin:architecture-candidate", () => writeArchitecture(runDir, targetRoot, {
      side: "candidate", revision: commit, contract: project.runtimeContract, verifiedIteration: iteration ?? 1,
    }));
    const presented = await present("candidate", iteration ? `-iteration-${iteration}` : "");
    await tracker.architecture(iteration ?? 1, commit, presented?.status === "rendered");
  };
  await gate("compile", compile ? "running" : "blocked");
  if (compile) {
    const passed = await step("twin:compile", async () => {
      await status("compiling", { commit, candidateRun: previous });
      return compile(candidate);
    });
    await gate("compile", passed ? "passed" : "failed");
    if (!passed) {
      await step("twin:compile-failed", () => status("compile-failed", { commit, candidateRun: previous }));
      return { promoted: false, result: "failed", checks: iteration ? await recordedFailedChecks(runDir, "compiler.json") : [] };
    }
  }
  if (project.runtimeContract && compile) {
    await gate("contract", "running");
    const contract = project.runtimeContract;
    const passed = await step("twin:contract", async () => {
      const result = await checkTwinContract(targetRoot, contract);
      await writeJson(path.join(runDir, "contract.json"), result);
      if (!result.passed) await status("contract-failed", { commit, failures: result.failures });
      return result.passed;
    });
    await gate("contract", passed ? "passed" : "failed");
    if (!passed) return { promoted: false, result: "failed", checks: ["runtime-contract"] };
  }
  await gate("fixtures", "running");
  const ready = await step("twin:fixture-preflight", async () => {
    const missing = project.deployment.fixtureRequirements.filter(key => !process.env[key]);
    if (missing.length || !driver || !compile || (unavailable && !driver.validateTarget)) {
      await status("blocked", { commit, candidateRun: previous, missing, driverConfigured: Boolean(driver) });
      return false;
    }
    return true;
  });
  await gate("fixtures", ready ? "passed" : "blocked");
  if (!ready || !driver) {
    if (blocked && offline) await step("twin:validate-offline", recordOffline);
    return { promoted: false, result: "blocked" };
  }
  const validateTarget = driver.validateTarget;
  const measure = async <T>(operation: string, validate: () => Promise<T>) => !iteration ?
    { verdict: await step(operation, validate), failure: undefined } : step(operation, async () => {
    try { return { verdict: await validate() }; }
    catch (error) {
      if (!(error instanceof TwinCandidateDeployFailure)) throw error;
      await status("deploy-failed", { commit });
      return { failure: error.check };
    }
  });
  await gate("smoke", "running");
  if (blocked && validateTarget) {
    const { verdict, failure } = await measure("twin:validate-target", () => validateTarget.call(driver, candidate));
    await gate("smoke", verdict?.browser ? "passed" : "failed");
    if (!verdict) return { promoted: false, result: "failed", checks: failure ? [failure] : [] };
    if (verdict.browser) await recordArchitecture();
    await step("twin:promotion-blocked", async () => {
      await recordOffline();
      await targetOnlyReceipt(verdict.browser ? "passed" : "failed");
      await status(verdict.browser ? "candidate-only" : "target-validation-failed", { commit, reason: blocked.reason });
      return blocked;
    });
    await gate("parity", "blocked");
    return { promoted: false, result: verdict.browser ? "candidate-only" : "failed", checks: iteration && !verdict.browser ?
      repairChecks(["target-browser"], await recordedFailedChecks(runDir, "workflow.json")) : [] };
  }
  const { verdict: parity, failure } = await measure("twin:validate", async () => {
    const verdict = await driver.validate(candidate);
    const visualPassed = !args.options?.modes.sameLookAndFeel || verdict.lookAndFeel === true;
    return { ...verdict, allowPromotion: visualPassed && await twinPromotionDecision(verdict) };
  });
  await gate("smoke", parity?.browser && !parity.legacyBlocked ? "passed" : parity?.legacyBlocked ? "blocked" : "failed");
  if (!parity) return { promoted: false, result: "failed", checks: failure ? [failure] : [] };
  const offlineVerdict = offline && await step("twin:validate-offline", recordOffline);
  if (parity.browser && !parity.legacyBlocked) await recordArchitecture();
  if (playbook.documentation) await step("twin:documentation", () => documentTwin({
    config: playbook.documentation!, runDir, runId: args.runId, title: playbook.title, commit, candidateRun: previous,
  }));
  const visualPassed = !args.options?.modes.sameLookAndFeel || parity.lookAndFeel === true;
  const passed = visualPassed && offlineVerdict?.passed !== false && (parity.allowPromotion ?? await twinPromotionDecision(parity));
  await gate("parity", passed ? "passed" : parity.legacyBlocked ? "blocked" : "failed");
  if (!passed) {
    const state = visualPassed && args.options?.modes.strictTwinParity === false ? "candidate-only" : "parity-failed";
    await step("twin:parity-failed", () => status(state, { commit }));
    return { promoted: false, result: iteration && parity.legacyBlocked ? "blocked" : "failed", checks: iteration ? repairChecks(
      Object.entries(parity).filter(([id, value]) => !["allowPromotion", "legacyBlocked"].includes(id) && value === false).map(([id]) => id),
      visualPassed ? [] : ["lookAndFeel"], offlineVerdict?.passed === false ? ["golden-master"] : [],
      await recordedFailedChecks(runDir, "parity.json")) : [] };
  }
  await gate("promotion", "running");
  await step("twin:promote", async () => {
    if (git(targetRoot, ["rev-parse", "HEAD"]) !== commit || git(targetRoot, ["status", "--porcelain", "--untracked-files=no"]))
      throw new Error("Candidate changed after generation.");
    await offloadArchitecture(runDir, args.runId, "candidate");
    await driver.promote(candidate);
    await status("completed", { commit });
  });
  await gate("promotion", "passed");
  return { promoted: true, result: "promoted" };
}
