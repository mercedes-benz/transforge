// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { checkpointRunAssets, restoreRunAssets, runAssetReceipt } from "../agents/asset-receipt.ts";
import { activeAgent, readRunAssets, recordedPlaybook } from "../agents/assets.ts";
import { admittedWorkflow } from "../agents/cluster-admission.ts";
import { verifyLegacyArchitecture } from "../checks/legacy-architecture.ts";
import { verifyLegacyDeployment } from "../checks/legacy-deployment.ts";
import { selectLiveNfrPlan } from "../checks/live-nfr-plan.ts";
import { runtimeFailure, verifyRuntimeParity } from "../checks/signed-runtime-evidence.ts";
import { verifyLegacyTraceability } from "../checks/legacy-traceability-gate.ts";
import type { Esb } from "../esb/index.ts";
import { configuredWriterAdmission } from "../esb/takeover-fence.ts";
import { assertCatalogPair, readRunPlaybook as loadPlaybook, readRunProject as loadProject } from "../project/catalog-source.ts";
import { permittedTarget } from "../console/onboarding.ts";
import { maxGenerationCap } from "./generation-budget.ts";
import { resolveProject } from "../project/resolve.ts";
import { businessSlices, readBusinessInventory, storeBusinessInventory } from "./business-parity.ts";
import { convertStage } from "./convert-stage.ts";
import { assertDeferredCandidate, deferredPromotionWaiting, waitForDeferredApproval, waitForDeferredParity } from "./deferred-parity.ts";
import { devLocalReceipt } from "./dev-local-receipt.ts";
import { documentationStage } from "./documentation-stage.ts";
import { generateLegacyDraft } from "./legacy-draft.ts";
import { reviewLegacyContract } from "./legacy-contract-review.ts";
import { approvedMutations, mutationPermission, mutationReview, mutationSignal, mutationTopic, mutationWaiting } from "./legacy-mutation.ts";
import { git, writeJson } from "./fsutil.ts";
import { recordLegacyPlan } from "./legacy-plan-stage.ts";
import { reviewLegacyReplay } from "./legacy-replay-stage.ts";
import { awaitInitialLegacySignIn, stopLegacySession, waitForLegacySignIn, watchLegacyAlerts } from "./legacy-session.ts";
import { dispatchLegacyUnits, registerLegacyUnitWorkflow } from "./legacy-unit.ts";
import { backendTarget } from "../playbook/target-stack.ts";
import { recordLegacyGateVerdict } from "./legacy-wiring-stage.ts";
import { verifyLegacyWave } from "./legacy-wave.ts";
import { liveFailureStep, liveReviewStep, restoreLiveRecovery, sealLiveFailure, sealLiveReview } from "./live-recovery.ts";
import { lockNfrReview } from "./nfr-stage.ts";
import { readNfrRevision, resolveNfrRevision } from "./nfr-contract-revision.ts";
import { waitForOperatorDecisions } from "./operator-decisions.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { provisionNfrTwins, stopNfrTwins } from "./nfr-twins.ts";
import { configRevision } from "./provenance.ts";
import { publishLiveCandidate, publishTarget, remoteTarget, retainCandidate } from "./publish-target.ts";
import { attachScaling, freezeParityThreshold, recordRunSettings, withoutParityThreshold, maybeRecordSpiderBaseline, prepare, runMode, runWorkerPreflight } from "./run-setup.ts";
import { models } from "./run-options.ts";
import { salvageStage } from "./salvage-stage.ts";
import { recordSourceOnly, sourceOnlyEvidence, sourceOnlyTopic, sourceOnlyWaiting } from "./source-only.ts";
import { recordFixtureTables } from "./source-only-fixture-tables.ts";
import { assertLegacyContract, contractDigest } from "./twin-contract-freeze.ts";
import type { RunArgs, RunDeps, SalvageSummary, Stage } from "./types.ts";
export const runWorkflowName = "tf4.run";
const approvalWaitSeconds = 3600, maxApprovalWaits = 168;
let activeDeps: RunDeps | undefined;
export function registerRunWorkflow(esb: Esb, newDeps: RunDeps) {
  activeDeps = newDeps;
  const { withWriter: admit, withDispatch } = configuredWriterAdmission(), legacyUnit = registerLegacyUnitWorkflow(esb, () => activeDeps!.runsDir, admit);
  return esb.register(runWorkflowName, admittedWorkflow(async (input: RunArgs) => {
    const args = { ...input, runId: esb.workflowId?.() ?? input.runId };
    const deps = activeDeps!;
    if (args.workerPreflight) await runWorkerPreflight(esb, deps.preflight);
    const repo = deps.repo ?? process.cwd();
    assertCatalogPair(args.projectFile, args.playbookFile);
    if (args.liveRecovery && (!args.contractReview || !args.agentId))
      throw new Error("Live recovery requires an approved conversion contract and pinned assets.");
    const assets = args.agentId ? await restoreRunAssets(args.runId, await esb.step("assets:snapshot", () =>
      admit(args.runId, "assets:snapshot", () => checkpointRunAssets(args.runId, async () => {
        if (!args.liveRecovery) return readRunAssets(repo, args.playbookFile, args.agentId!);
        const frozen = await runAssetReceipt(args.liveRecovery.parent.runId);
        if (!frozen) throw new Error("The original run assets are unavailable.");
        return frozen;
      })))) : undefined;
    const stage: Stage = { esb, deps, assets, options: args.options,
      run: (name, fn) => esb.step(name, () => admit(args.runId, name, async () => { deps.onStep?.(name); return fn(); })) };
    const resolved = await freezeParityThreshold(esb, await attachScaling(stage, resolveProject(await loadProject(args.projectFile), await loadPlaybook(args.playbookFile, recordedPlaybook(repo, args.playbookFile, assets))), path.join(deps.runsDir, args.runId)));
    if (args.options?.sourceRepo) resolved.project.source.repo = args.options.sourceRepo;
    const targetOverride = args.options?.targetRepo && permittedTarget(args.options.targetRepo, process.env);
    if (targetOverride) resolved.project.target.repo = targetOverride;
    if (args.options?.maxConvertIterations) resolved.playbook.loop.maxConvertIterations = args.options.maxConvertIterations;
    if (args.options?.maxParallelSlices && stage.scaling) stage.scaling.maxParallelSlices = args.options.maxParallelSlices;
    const runDir = path.join(deps.runsDir, args.runId);
    const rawAdaptive = args.options?.modes.sourceOnly ? resolved.project.sourceOnly?.generationBudget : undefined;
    if (rawAdaptive && args.runBudget !== undefined) throw new Error("The run budget is determined by the source-only generation plan.");
    const budgets = { ...resolved.playbook.budgets, ...(args.runBudget ? { perRunRawTokens: args.runBudget, perTurnRawTokens: Math.min(resolved.playbook.budgets.perTurnRawTokens, args.runBudget) } : {}),
      ...(args.options?.perTurnRawTokens && { perTurnRawTokens: args.options.perTurnRawTokens }),
      ...(args.options?.perRunRawTokens && { perRunRawTokens: args.options.perRunRawTokens }) };
    const adaptiveBudget = rawAdaptive && ("perRunRawTokens" in rawAdaptive || args.options?.perRunRawTokens || args.options?.perTurnRawTokens ? {
      perRunRawTokens: Math.min(maxGenerationCap, args.options?.perRunRawTokens ?? ("perRunRawTokens" in rawAdaptive ? rawAdaptive.perRunRawTokens : budgets.perRunRawTokens)),
      perTurnRawCeiling: args.options?.perTurnRawTokens ?? ("perTurnRawCeiling" in rawAdaptive && rawAdaptive.perTurnRawCeiling !== undefined ? Math.max(rawAdaptive.perTurnRawCeiling, budgets.perTurnRawTokens) : budgets.perTurnRawTokens),
    } : rawAdaptive);
    const selected = activeAgent(assets);
    const config = selected?.image ? { ...resolved.playbook.agent, runtime: selected.runtime,
      images: { ...resolved.playbook.agent.images, [selected.runtime]: selected.image } } : resolved.playbook.agent;
    const modelOverrides = args.options ? { primary: args.options.primary, secondary: args.options.secondary } : undefined;
    const agent = deps.agentFor(args.runId, runDir, budgets, config, assets, modelOverrides);
    const blocks = deps.blocksFor(args.runId, runDir, config, assets);
    const status = (state: string, extra: object = {}, checkpoint = state) => stage.run(`status:${checkpoint}`, async () => {
      await writeJson(path.join(runDir, "status.json"), { runId: args.runId, state, ...extra, ...devLocalReceipt, at: new Date().toISOString() });
      return state;
    });
    const options = args.options, { interactive, remote, nfr, sourceOnly } = runMode(resolved, options);
    const recoverable = remote && interactive && !sourceOnly && args.contractReview && !!args.agentId &&
      options?.operator?.authMode === "interactive-novnc";
    if (args.liveRecovery && !recoverable) throw new Error("Live recovery requires interactive remote conversion.");
    const configSha256 = recoverable ? contractDigest({ resolved: withoutParityThreshold(resolved), assets, options, budgets }) : "";
    let reviewSha256: string | undefined;
    let session: string | undefined, stopAlerts: (() => void) | undefined;
    let lockedNfr: LockedNfrRules | undefined;
    let readyTwins: string[] = [];
    async function activateNfr(contract: Awaited<ReturnType<typeof lockNfrReview>>, torque?: Awaited<ReturnType<typeof recordLegacyPlan>>["schema"]) {
      const rules = lockedNfr = contract.rules;
      if (rules.some(rule => rule.mode === "twin-mock" || rule.assumedTwinModule)) {
        await status("provisioning-nfr-twins");
        try {
          readyTwins = (await stage.run("nfr:provision-twins", () => provisionNfrTwins(args.runId, rules, process.env, { runDir, torque }))).map(twin => twin.module);
        } catch (error) {
          await status("blocked");
          throw error;
        }
      }
      return contract;
    }
    async function reviewNfr(torque?: Awaited<ReturnType<typeof recordLegacyPlan>>["schema"]) {
      if (nfr) return activateNfr(await lockNfrReview(stage, args.runId, runDir, nfr, status, resolved.project.target.repo), torque);
    }
    async function signIn() {
      if (options?.operator?.authMode !== "interactive-novnc") return;
      stopAlerts = watchLegacyAlerts(runDir, process.env.TF4_LEGACY_AUTH_WEBHOOK);
      await status("waiting_auth");
      await awaitInitialLegacySignIn(stage, deps.runsDir, runDir, resolved.project, options, name => { session = name; },
        attempt => status("waiting_auth", {}, `waiting_auth:${attempt}`));
    }
    try {
    const recovery = args.liveRecovery && await stage.run("enterprise:restore-live-recovery", () =>
      restoreLiveRecovery(runDir, args.runId, args.liveRecovery!, configSha256, resolved.project.source.commit).then(async restored => { await recordRunSettings(runDir, resolved, stage); return restored; }));
    if (!recovery && !nfr) await signIn();
    if (!recovery) await stage.run("prepare", async () => {
      const revision = configRevision(deps.repo);
      await prepare(runDir, resolved.project.source, resolved.project.target.repo, resolved.project.target.branch, !!session).then(() => recordRunSettings(runDir, resolved, stage));
      return { revision };
    });
    if (!recovery) await maybeRecordSpiderBaseline(stage, blocks, runDir, resolved, options);
    if (remote || (resolved.playbook.tracks && !resolved.playbook.legacyInventory)) {
      const initialPlan = !recovery ? await stage.run("inventory:deterministic-plan", () =>
        recordLegacyPlan(args.runId, runDir, resolved, options?.operator?.embeddingModel)) : undefined;
      if (nfr && initialPlan) await stage.run("nfr:decision-review", () =>
        writeJson(path.join(runDir, "inventory", "operator-decisions-0.json"), initialPlan.decisionReview));
      const contract = recovery ? recovery.review.contract && await activateNfr(recovery.review.contract, recovery.review.initialSchema) :
        await reviewNfr(initialPlan!.schema);
      const nfrRules = contract?.rules;
      const deferred = sourceOnly && contract ? sourceOnlyEvidence(sourceOnly, contract.rules, readyTwins, contract.sha256) : undefined;
      if (deferred) {
        await status(sourceOnlyWaiting);
        const choice = await esb.receive<{ confirmed: boolean; by: string }>(sourceOnlyTopic, 604800);
        if (choice?.confirmed !== true || !choice.by) throw new Error("Source-only conversion requires operator confirmation.");
        await stage.run("source-only:record", () => recordSourceOnly(runDir, resolved.project.target.repo, deferred, choice.by));
      } else if (nfr || recovery) await signIn();
      const plan = recovery?.review.plan ?? await waitForOperatorDecisions(stage, args.runId, runDir, initialPlan!, status, deps.seedDirectory, contract,
        deferred ? Object.keys(deferred.inputs) : [], args.contractReview === true);
      if (deferred) await stage.run("source-only:fixture-table-map", async () => {
        const map = await recordFixtureTables(runDir, plan.traceability, plan.schema);
        return map.sha256;
      });
      const reviewReplay = () => reviewLegacyReplay(stage, args.runId, runDir, plan.replay, status, session, options?.operator, resolved.playbook.layoutContext);
      let replay = recovery?.replay ?? (deferred ? undefined : await reviewReplay());
      const replayReady = deferred || (replay && !replay.blocking.length);
      let mutations = replay?.mutations ?? [];
      const database = plan.decisions.database;
      const planned = plan.units.length;
      const contextReady = recovery ? planned : await dispatchLegacyUnits(esb, legacyUnit, args.runId, runDir, plan.units, plan.nodes,
        Math.min(16_000, budgets.perTurnRawTokens, budgets.perRunRawTokens), admit, withDispatch);
      if (planned && replayReady && contextReady === planned && Object.values(plan.gates).every(gate => gate === "passed") &&
          !plan.missingInputs.length && deps.buildCandidateImage && config.runtime === "codex" &&
          options?.primary === models.primary && options.secondary === models.secondary) {
        const recordedRevision = await readNfrRevision(runDir);
        const reviewed = !recovery && args.contractReview ?
          await reviewLegacyContract(stage, runDir, args.runId, plan, replay?.sha256, contract?.sha256) : undefined;
        const verifyContract = recovery ? async () => {
          await assertLegacyContract(runDir, recovery.review.owner, recovery.review.contractSha256);
        } : reviewed;
        if (recoverable && !recordedRevision && replay && (reviewed || recovery))
          reviewSha256 = await stage.run(liveReviewStep, () => sealLiveReview(runDir, recovery?.review ?? {
            configSha256, owner: args.runId, contractSha256: reviewed!.digest, replay: replay!, contract, plan, initialSchema: initialPlan!.schema,
          }));
        await status("converting-enterprise-draft");
        const currentPlaybook = recordedRevision ? await loadPlaybook(args.playbookFile) : resolved.playbook;
        const revised = recordedRevision && resolveNfrRevision(contract, recordedRevision, currentPlaybook.spec);
        const rules = revised?.rules ?? nfrRules ?? [];
        const pdf = currentPlaybook.spec?.svfPdf;
        const proofContext = { profile: currentPlaybook.legacyDispatch?.proofs,
          pdf: pdf && rules.some(rule => rule.id === pdf.nfr && rule.mode === "twin-mock" && rule.spec === "headless-pdf") ?
            pdf.endpoint : undefined };
        let provisionRevision: Promise<void> | undefined;
        const revision = revised && { ...revised, recorded: recordedRevision, provision: () => provisionRevision ??= (async () => {
          lockedNfr = rules;
          const endpoints = await provisionNfrTwins(args.runId, rules, process.env, { runDir, torque: plan.schema });
          readyTwins = endpoints.map(twin => twin.module);
        })() };
        const backend = backendTarget(resolved.playbook.targetStack);
        const dotnetRequest = backend === "aspnet-core" ? { backend } : {};
        const verify = async (canMutate: (action: string) => boolean, sourceOnlyEvidence: typeof deferred | null = deferred) => {
          const targetDir = path.join(runDir, "target");
          const candidateSha = git(targetDir, ["rev-parse", "HEAD"]);
          const build = await deps.buildCandidateImage!({ runId: args.runId, candidateSha, ...(sourceOnlyEvidence && { runTests: true }), ...dotnetRequest, ...(stage.scaling?.buildCache && { buildCache: { project: resolved.project.name } }) })
            .catch(() => ({ passed: false as const, failures: ["Isolated enterprise build verification was unavailable."] }));
          const candidate = build.passed ? { runId: args.runId, candidateSha, imageDigest: build.imageDigest } : undefined;
          const [traceability, architecture] = await Promise.all([
            verifyLegacyTraceability({ runId: args.runId, contract: plan.traceability,
              candidateSha, candidate, canMutate, sourceDir: path.join(runDir, "source"), targetDir, ...dotnetRequest },
            build.passed ? deps.verifyTraceability : undefined),
            verifyLegacyArchitecture(targetDir, resolved.project.architecture, build, backend),
          ]);
          const deployment = sourceOnlyEvidence || !architecture.passed ? undefined :
            await verifyLegacyDeployment(candidate, plan.schema, plan.expectedSeed, deps.verifyDeployment, selectLiveNfrPlan(resolved.project.liveNfr, rules.map(rule => rule.verifier)));
          const runtime = sourceOnlyEvidence ? undefined : deps.verifyRuntimeReplay && deployment?.passed && replay && session && candidate && interactive ?
            await deps.verifyRuntimeReplay(candidate, { runDir, manifest: replay, session, minSsim: interactive.minSsim,
              canMutate, secret: database?.mode === "secret-ref" ? database.name : undefined, ...(stage.scaling && { scaling: stage.scaling }) })
              .catch(runtimeFailure) :
            await verifyRuntimeParity(candidate, mutations.every(action => canMutate(action.actionId)) && deps.verifyRuntimeParity ?
              binding => deps.verifyRuntimeParity!(binding, canMutate) : undefined, deps.liveVerifierKeys);
          const verdict = await recordLegacyGateVerdict(runDir, plan.entryPoints, planned,
            contextReady, plan.gates, plan.missingInputs, rules, readyTwins, build, traceability, architecture, runtime, deployment,
            plan.assumedCount, sourceOnlyEvidence ?? undefined, proofContext);
          return { ...verdict, candidateSha };
        };
        const reviewMutations = async (round: number | "deferred-parity") => {
          if (!(deps.verifyRuntimeReplay || deps.verifyRuntimeParity || deps.verifyTraceability) || !mutations.length) return () => false;
          const review = await stage.run(`mutation:review:${round}`, async () => {
            const candidateSha = git(path.join(runDir, "target"), ["rev-parse", "HEAD"]);
            const review = mutationReview.parse({ candidateSha, actions: mutations });
            await writeJson(path.join(runDir, "inventory", "mutation-review.json"), review);
            await writeJson(path.join(runDir, "status.json"), { runId: args.runId, state: mutationWaiting, ...devLocalReceipt, at: new Date().toISOString() });
            return review;
          });
          const signal = await esb.receive<unknown>(`${mutationTopic}:${review.candidateSha}`, 604800);
          const approved = await stage.run(`mutation:check:${round}`, async () => {
            const notice = mutationSignal.safeParse(signal);
            await writeJson(path.join(runDir, "status.json"), { runId: args.runId, state: "converting-enterprise-draft", ...devLocalReceipt, at: new Date().toISOString() });
            return notice.success && notice.data.candidateSha === review.candidateSha ?
              approvedMutations(args.runId, notice.data.stateVersion, review.candidateSha) : [];
          });
          return mutationPermission(review, approved);
        };
        const result = await generateLegacyDraft({ ...stage, targetStack: resolved.playbook.targetStack, verifyContract,
          liveRecovery: recovery?.cursor,
          slicePlanningTokens: budgets.slicePlanningTokens,
          trackBudgets: budgets.tracks && Object.fromEntries(Object.entries(budgets.tracks).map(([track, item]) => [track, item.sliceRawTokens])),
          retainCandidate: remote ? (step, sha) => retainCandidate(runDir, resolved.project.target.repo, args.runId, step, sha) : undefined },
          agent, runDir, plan, nfrRules ?? [], (_round, _dir, canMutate) => verify(canMutate), resolved.playbook.loop,
          budgets.perTurnRawTokens, resolved.project.architecture, mutations.length ? reviewMutations : undefined, deferred && adaptiveBudget ? {
          settings: adaptiveBudget,
          agentFor: allowance => deps.agentFor(args.runId, runDir, allowance, config, assets, modelOverrides),
        } : undefined, deferred ? async ({ candidateSha, completedUnits }) => {
          const build = await deps.buildCandidateImage!({ runId: args.runId, candidateSha, ...dotnetRequest, ...(stage.scaling?.buildCache && { buildCache: { project: resolved.project.name } }) })
            .catch(() => ({ passed: false as const, failures: ["Isolated enterprise build verification was unavailable."] }));
          return verifyLegacyWave(path.join(runDir, "target"), plan.entryPoints, completedUnits,
            rules.flatMap(rule => rule.banLegacyLibs), build, resolved.project.architecture, proofContext);
        } : undefined, revision);
        if (result.verificationBlocked) {
          await status("blocked");
          throw new Error(result.verificationBlocked);
        }
        if (!deferred && remote && await publishLiveCandidate(stage, runDir, resolved.project.target.repo, args.runId, result, undefined, { project: resolved.project.name }))
          return await status("completed").then(() => undefined);
        if (deferred && result.allowParityPending && result.candidateSha && !result.failures.length) {
          const commit = result.candidateSha;
          if (options?.modes.deferParity) {
            await waitForDeferredParity(stage, runDir, commit, status);
            await stage.run("deferred-parity:bind", async () => assertDeferredCandidate(runDir, commit));
            await signIn();
            replay = await reviewReplay();
            if (!replay || replay.blocking.length) throw new Error("Deferred parity requires a complete reviewed replay.");
            mutations = replay.mutations;
            const permission = await reviewMutations("deferred-parity");
            const parity = await stage.run("deferred-parity:verify", async () => {
              assertDeferredCandidate(runDir, commit);
              return verify(permission, null);
            });
            if (!parity.allowPublication || parity.failures.length) throw new Error("The frozen candidate did not clear live parity.");
            await waitForDeferredApproval(stage, status, deferredPromotionWaiting);
            await stage.run("publish:deferred-parity", async () => {
              assertDeferredCandidate(runDir, commit);
              await publishTarget(runDir, resolved.project.target.repo, args.runId, commit);
            });
            await status("completed");
            return;
          }
          await stage.run("publish:parity-pending", () => publishTarget(runDir, resolved.project.target.repo, args.runId, commit, true));
          await status("published-parity-pending");
          return;
        }
      } else await stage.run("inventory:go-rules-verdict", () => recordLegacyGateVerdict(runDir, plan.entryPoints, planned,
        contextReady, plan.gates, [...plan.missingInputs, ...(!replayReady ? ["reviewed-replay-manifest"] : [])], nfrRules ?? [],
        readyTwins, undefined, undefined, undefined, undefined, undefined, plan.assumedCount, deferred));
      await status("blocked");
      throw new Error("Enterprise conversion is blocked until the deterministic plan gates are implemented and pass.");
    }
    await status("salvaging");
    const salvage: SalvageSummary = args.options?.modes.salvageAndDomainGraph === false
      ? await stage.run("salvage:skipped", async () => {
        await mkdir(path.join(runDir, "salvaged"), { recursive: true });
        return { counts: {}, hashes: {}, mediaHashes: [], summaries: {}, failures: {} };
      })
      : await salvageStage(stage, resolved, runDir, agent, args.only, args.reuse ? { runDir: path.join(deps.runsDir, args.reuse), redo: args.redo ?? [] } : undefined, blocks);
    const nfrRules = !args.only ? (await reviewNfr())?.rules : undefined;
    if (nfr && !session && !args.only) await signIn();
    const business = interactive && session ? {
      session, minSsim: interactive.minSsim,
      slices: await stage.run("salvage:business-inventory", async () => {
        if (!salvage.hashes[interactive.inventory]) throw new Error("The independent business inventory check did not pass.");
        const inventory = await readBusinessInventory(resolved, runDir);
        const slices = businessSlices(inventory, resolved.project.parityReadOnlyPaths ?? []);
        await storeBusinessInventory(args.runId, inventory, options?.operator?.embeddingModel);
        return slices;
      }),
    } : undefined;
    if (args.only) {
      await documentationStage(stage, resolved, args.runId, runDir, salvage, [], agent);
      await status("completed-partial", { only: args.only, counts: salvage.counts, failures: salvage.failures });
      return { runId: args.runId, only: args.only, counts: salvage.counts, outcomes: [] };
    }
    let approval = null;
    if (args.options?.modes.salvageAndDomainGraph !== false) {
      await status("waiting-for-assets-approval", { counts: salvage.counts, failures: salvage.failures, contactSheet: path.join(runDir, "contact-sheet.html") });
      for (let wait = 0; wait < maxApprovalWaits && !approval; wait++) approval = await esb.waitForApproval("assets", approvalWaitSeconds);
      if (!approval) throw new Error("The assets gate was not approved in time.");
    }
    await status("converting", { approval });
    const outcomes = await convertStage(stage, resolved, runDir, args.runId, agent, salvage, blocks, args.referencesDir, args.playbookFile, business, nfrRules);
    await documentationStage(stage, resolved, args.runId, runDir, salvage, outcomes, agent);
    if (remoteTarget(resolved.project.target.repo)) {
      const commit = outcomes.at(-1)?.commit;
      if (!business || outcomes.length !== business.slices.length || !commit)
        throw new Error("Remote publication requires all conversion gates.");
      await stage.run("legacy:publish-check", () => waitForLegacySignIn(runDir, business.session));
      await stage.run("publish", async () => { await publishTarget(runDir, resolved.project.target.repo, args.runId, commit); return commit; });
    }
    await status("completed", { outcomes });
    return { runId: args.runId, outcomes };
    } catch (error) {
      if (reviewSha256) {
        const digest = reviewSha256;
        await stage.run(liveFailureStep, () => sealLiveFailure(runDir, args.runId, digest).catch(() => undefined));
      }
      throw error;
    } finally {
      if (stopAlerts) stopAlerts();
      if (session) {
        const name = session;
        await stage.run("legacy:stop", () => stopLegacySession(name));
      }
      if (lockedNfr?.some(rule => rule.mode === "twin-mock" || rule.assumedTwinModule)) {
        const rules = lockedNfr;
        await stage.run("nfr:stop-twins", () => stopNfrTwins(args.runId, rules));
      }
    }
  }));
}
