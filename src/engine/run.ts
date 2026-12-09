// Implements run.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { recordRunAssets } from "../agents/asset-receipt.ts";
import { activeAgent, readRunAssets, recordedPlaybook } from "../agents/assets.ts";
import { admittedWorkflow } from "../agents/cluster-admission.ts";
import { verifyLegacyArchitecture } from "../checks/legacy-architecture.ts";
import { verifyLegacyDeployment } from "../checks/legacy-deployment.ts";
import { selectLiveNfrPlan } from "../checks/live-nfr-plan.ts";
import { verifyRuntimeParity } from "../checks/signed-runtime-evidence.ts";
import { verifyLegacyTraceability } from "../checks/legacy-traceability-gate.ts";
import type { Esb } from "../esb/index.ts";
import { configuredWriterAdmission } from "../esb/takeover-fence.ts";
import { loadPlaybook } from "../playbook/schema.ts";
import { loadProject } from "../project/schema.ts";
import { resolveProject } from "../project/resolve.ts";
import { businessSlices, readBusinessInventory, storeBusinessInventory } from "./business-parity.ts";
import { convertStage } from "./convert-stage.ts";
import { assertDeferredCandidate, deferredPromotionWaiting, waitForDeferredApproval, waitForDeferredParity } from "./deferred-parity.ts";
import { devLocalReceipt } from "./dev-local-receipt.ts";
import { documentationStage } from "./documentation-stage.ts";
import { generateLegacyDraft } from "./legacy-draft.ts";
import { approvedMutations, mutationPermission, mutationReview, mutationSignal, mutationTopic, mutationWaiting } from "./legacy-mutation.ts";
import { git, writeJson } from "./fsutil.ts";
import { recordLegacyPlan } from "./legacy-plan-stage.ts";
import { reviewLegacyReplay } from "./legacy-replay-stage.ts";
import { awaitInitialLegacySignIn, stopLegacySession, waitForLegacySignIn, watchLegacyAlerts } from "./legacy-session.ts";
import { dispatchLegacyUnits, registerLegacyUnitWorkflow } from "./legacy-unit.ts";
import { recordLegacyGateVerdict } from "./legacy-wiring-stage.ts";
import { verifyLegacyWave } from "./legacy-wave.ts";
import { lockNfrReview } from "./nfr-stage.ts";
import { readNfrRevision, resolveNfrRevision } from "./nfr-contract-revision.ts";
import { waitForOperatorDecisions } from "./operator-decisions.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";
import { provisionNfrTwins, stopNfrTwins } from "./nfr-twins.ts";
import { configRevision } from "./provenance.ts";
import { publishTarget, remoteTarget, retainCandidate } from "./publish-target.ts";
import { prepare, runMode, runWorkerPreflight } from "./run-setup.ts";
import { models } from "./run-options.ts";
import { salvageStage } from "./salvage-stage.ts";
import { recordSourceOnly, sourceOnlyEvidence, sourceOnlyTopic, sourceOnlyWaiting } from "./source-only.ts";
import { recordFixtureTables } from "./source-only-fixture-tables.ts";
import type { RunArgs, RunDeps, SalvageSummary, Stage } from "./types.ts";
export const runWorkflowName = "tf4.run";
const approvalWaitSeconds = 3600;
const maxApprovalWaits = 168;
let activeDeps: RunDeps | undefined;
/** Registers the durable prepare, salvage, approval and conversion workflow. */
export function registerRunWorkflow(esb: Esb, newDeps: RunDeps) {
  activeDeps = newDeps;
  const { withWriter: admit, withDispatch } = configuredWriterAdmission(), legacyUnit = registerLegacyUnitWorkflow(esb, () => activeDeps!.runsDir, admit);
  return esb.register(runWorkflowName, admittedWorkflow(async (input: RunArgs) => {
    const args = { ...input, runId: esb.workflowId?.() ?? input.runId };
    const deps = activeDeps!;
    if (args.workerPreflight) await runWorkerPreflight(esb, deps.preflight);
    const repo = deps.repo ?? process.cwd();
    const assets = args.agentId ? await esb.step("assets:snapshot", () => admit(args.runId, "assets:snapshot", async () =>
      recordRunAssets(args.runId, await readRunAssets(repo, args.playbookFile, args.agentId!)))) : undefined;
    const stage: Stage = { esb, deps, assets, options: args.options,
      run: (name, fn) => esb.step(name, () => admit(args.runId, name, async () => { deps.onStep?.(name); return fn(); })) };
    const resolved = resolveProject(await loadProject(args.projectFile), await loadPlaybook(args.playbookFile, recordedPlaybook(repo, args.playbookFile, assets)));
    const runDir = path.join(deps.runsDir, args.runId);
    const adaptiveBudget = args.options?.modes.sourceOnly ? resolved.project.sourceOnly?.generationBudget : undefined;
    if (adaptiveBudget && args.runBudget !== undefined) throw new Error("The run budget is determined by the source-only generation plan.");
    const budgets = { ...resolved.playbook.budgets, ...(args.runBudget ? { perRunRawTokens: args.runBudget, perTurnRawTokens: Math.min(resolved.playbook.budgets.perTurnRawTokens, args.runBudget) } : {}) };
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
    let session: string | undefined;
    let stopAlerts: (() => void) | undefined;
    let lockedNfr: LockedNfrRules | undefined;
    let readyTwins: string[] = [];
    async function reviewNfr(torque?: Awaited<ReturnType<typeof recordLegacyPlan>>["schema"]) {
      if (!nfr) return;
      const contract = await lockNfrReview(stage, args.runId, runDir, nfr, status, resolved.project.target.repo);
      const rules = contract.rules;
      lockedNfr = rules;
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
    async function signIn() {
      if (options?.operator?.authMode !== "interactive-novnc") return;
      stopAlerts = watchLegacyAlerts(runDir, process.env.TF4_LEGACY_AUTH_WEBHOOK);
      await status("waiting_auth");
      await awaitInitialLegacySignIn(stage, deps.runsDir, runDir, resolved.project, options, name => { session = name; },
        attempt => status("waiting_auth", {}, `waiting_auth:${attempt}`));
    }
    try {
    if (!nfr) await signIn();
    await stage.run("prepare", async () => {
      const revision = configRevision(deps.repo);
      await prepare(runDir, resolved.project.source, resolved.project.target.repo, resolved.project.target.branch, !!session);
      return { revision };
    });
    if (remote || resolved.playbook.tracks) {
      const initialPlan = await stage.run("inventory:deterministic-plan", () =>
        recordLegacyPlan(args.runId, runDir, resolved, options?.operator?.embeddingModel));
      if (nfr) await stage.run("nfr:decision-review", () =>
        writeJson(path.join(runDir, "inventory", "operator-decisions-0.json"), initialPlan.decisionReview));
      const contract = await reviewNfr(initialPlan.schema);
      const nfrRules = contract?.rules;
      const deferred = sourceOnly && contract ? sourceOnlyEvidence(sourceOnly, contract.rules, readyTwins, contract.sha256) : undefined;
      if (deferred) {
        await status(sourceOnlyWaiting);
        const choice = await esb.receive<{ confirmed: boolean; by: string }>(sourceOnlyTopic, 604800);
        if (choice?.confirmed !== true || !choice.by) throw new Error("Source-only conversion requires operator confirmation.");
        await stage.run("source-only:record", () => recordSourceOnly(runDir, resolved.project.target.repo, deferred, choice.by));
      } else if (nfr) await signIn();
      const plan = await waitForOperatorDecisions(stage, args.runId, runDir, initialPlan, status, deps.seedDirectory, contract,
        deferred ? Object.keys(deferred.inputs) : []);
      if (deferred) await stage.run("source-only:fixture-table-map", async () => {
        const map = await recordFixtureTables(runDir, plan.traceability, plan.schema);
        return map.sha256;
      });
      const reviewReplay = () => reviewLegacyReplay(stage, args.runId, runDir, plan.replay, status, session, options?.operator);
      let replay = deferred ? undefined : await reviewReplay();
      const replayReady = deferred || (replay && !replay.blocking.length);
      let mutations = replay?.mutations ?? [];
      const database = plan.decisions.database;
      const planned = plan.units.length;
      const contextReady = await dispatchLegacyUnits(esb, legacyUnit, args.runId, runDir, plan.units, plan.nodes,
        Math.min(16_000, budgets.perTurnRawTokens, budgets.perRunRawTokens), admit, withDispatch);
      if (planned && replayReady && contextReady === planned && Object.values(plan.gates).every(gate => gate === "passed") &&
          !plan.missingInputs.length && deps.buildCandidateImage && config.runtime === "codex" &&
          options?.primary === models.primary && options.secondary === models.secondary) {
        await status("converting-enterprise-draft");
        const recordedRevision = await readNfrRevision(runDir);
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
        const verify = async (canMutate: (action: string) => boolean, sourceOnlyEvidence: typeof deferred | null = deferred) => {
          const targetDir = path.join(runDir, "target");
          const candidateSha = git(targetDir, ["rev-parse", "HEAD"]);
          const build = await deps.buildCandidateImage!({ runId: args.runId, candidateSha, ...(sourceOnlyEvidence && { runTests: true }) })
            .catch(() => ({ passed: false as const, failures: ["Isolated enterprise build verification was unavailable."] }));
          const candidate = build.passed ? { runId: args.runId, candidateSha, imageDigest: build.imageDigest } : undefined;
          const [traceability, architecture, deployment] = await Promise.all([
            verifyLegacyTraceability({ runId: args.runId, contract: plan.traceability,
              candidateSha, candidate, canMutate, sourceDir: path.join(runDir, "source"), targetDir },
            build.passed ? deps.verifyTraceability : undefined),
            verifyLegacyArchitecture(targetDir, resolved.project.architecture, build),
            sourceOnlyEvidence ? undefined : verifyLegacyDeployment(candidate, plan.schema, plan.expectedSeed, deps.verifyDeployment, selectLiveNfrPlan(resolved.project.liveNfr, rules.map(rule => rule.verifier))),
          ]);
          const runtime = sourceOnlyEvidence ? undefined : deps.verifyRuntimeReplay && deployment?.passed && replay && session && candidate && interactive ?
            await deps.verifyRuntimeReplay(candidate, { runDir, manifest: replay, session, minSsim: interactive.minSsim,
              canMutate, secret: database?.mode === "secret-ref" ? database.name : undefined })
              .catch(() => ({ passed: false, observations: [] })) :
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
        const result = await generateLegacyDraft({ ...stage, retainCandidate: remote ? (step, sha) => retainCandidate(runDir, resolved.project.target.repo, args.runId, step, sha) : undefined },
          agent, runDir, plan, nfrRules ?? [], (_round, _dir, canMutate) => verify(canMutate), resolved.playbook.loop,
          budgets.perTurnRawTokens, resolved.project.architecture, mutations.length ? reviewMutations : undefined, deferred && adaptiveBudget ? {
          settings: adaptiveBudget,
          agentFor: allowance => deps.agentFor(args.runId, runDir, allowance, config, assets, modelOverrides),
        } : undefined, deferred ? async ({ candidateSha, completedUnits }) => {
          const build = await deps.buildCandidateImage!({ runId: args.runId, candidateSha })
            .catch(() => ({ passed: false as const, failures: ["Isolated enterprise build verification was unavailable."] }));
          return verifyLegacyWave(path.join(runDir, "target"), plan.entryPoints, completedUnits,
            rules.flatMap(rule => rule.banLegacyLibs), build, resolved.project.architecture, proofContext);
        } : undefined, revision);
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
