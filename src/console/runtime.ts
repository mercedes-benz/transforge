// Implements runtime.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import type { DBOSClient } from "@dbos-inc/dbos-sdk";
import { z } from "zod";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { BudgetedAgent } from "../agents/agent.ts";
import { CrossplaneAgent, kubectl, preflightCrossplane } from "../agents/crossplane.ts";
import { agentCapacityAvailable } from "../agents/cluster-admission.ts";
import { verifyAgentEgressDns } from "../agents/egress-dns.ts";
import { CrossplaneBlocks } from "../blocks/browser.ts";
import { configuredVerifyBuilder } from "../checks/verify-image-builder.ts";
import { configuredVerifyDeployment } from "../checks/verify-deployment-producer.ts";
import { configuredRuntimeReplay } from "../checks/verify-runtime-replay.ts";
import { git } from "../engine/fsutil.ts";
import { readNfrRevision } from "../engine/nfr-contract-revision.ts";
import { readPlanV2 } from "../engine/legacy-plan-v2.ts";
import { registerRunWorkflow, runWorkflowName } from "../engine/run.ts";
import { newRunOptions, type TwinRunOptions } from "../engine/run-options.ts";
import { sourceOnlyTopic } from "../engine/source-only.ts";
import { compileTwinCandidate } from "../engine/twin-compiler.ts";
import { loadTwinProject, registerTwinGeneration, twinGenerationWorkflowName, type TwinCandidateDriver } from "../engine/twin-generation.ts";
import { DbosEsb, withClient } from "../esb/dbos.ts";
import { configuredAdmission } from "../esb/cluster-admission.ts";
import { approvalTopic, type Approval } from "../esb/index.ts";
import { runQueue } from "../esb/run-queue.ts";
import { loadPlaybook } from "../playbook/schema.ts";
import { loadProject } from "../project/schema.ts";
import { cleanRetryTarget, enterpriseRetryStep, legacyBlockedBeforeGeneration, promotionFiles, promotionProvenance, retryProvenance, type RunAction } from "./actions.ts";
import { containedFile, runId } from "./artifacts.ts";
import { relayAdmission } from "./admission-dispatch.ts";
import { withReplaySetting } from "./replay-setting.ts";
import { provedEnterpriseRewind, rewindJournalDigest } from "./rewind-proof.ts";
import type { ConsoleVerifier } from "./verifier-config.ts";
import { registerWorkerSmoke } from "./worker-smoke.ts";

const configuredProfile = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(100),
  kind: z.enum(["conversion", "twin"]).default("conversion"),
  project: z.string().endsWith(".yaml"),
  playbook: z.string().endsWith(".yaml"),
  reuse: runId.optional(),
  candidateRun: runId.optional(),
  history: z.array(runId).max(50).default([]),
  codeUrl: z.url({ protocol: /^https$/ }).optional(),
  prUrl: z.url({ protocol: /^https$/ }).optional(),
});
type Profile = z.infer<typeof configuredProfile>;

/** Returns catalog. */
export async function catalog(repo: string, configuration?: string) {
  if (!configuration) return [];
  const profiles = z.array(configuredProfile).max(50).parse(JSON.parse(await readFile(configuration, "utf8")));
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error("Duplicate console profile.");
  return Promise.all(profiles.map(async profile => {
    const [project, playbook] = await Promise.all([containedFile(repo, profile.project), containedFile(repo, profile.playbook)]);
    if (!project || !playbook) throw new Error("Invalid console profile file.");
    const [projectData, playbookData] = profile.kind === "conversion"
      ? await Promise.all([loadProject(project), loadPlaybook(playbook)])
      : await Promise.all([loadTwinProject(project), loadTwinPlaybook(playbook)]);
    if (profile.kind === "twin" && (!("generation" in playbookData) || !playbookData.generation || profile.reuse))
      throw new Error("Twin profiles require a generation contract and cannot reuse browser-conversion salvage.");
    if (profile.kind === "conversion" && profile.candidateRun)
      throw new Error("Only twin profiles may rebuild a recorded candidate.");
    return { ...profile, project, playbook, projectName: projectData.name, playbookTitle: playbookData.title, playbookId: playbookData.id };
  }));
}

/** Run Runtime. */
export function runRuntime(repo: string, runsRoot: string, drivers?: ReadonlyMap<string, TwinCandidateDriver>, verifier?: ConsoleVerifier,
  env = process.env) {
  const admission = configuredAdmission(env);
  const queueOnly = env.TF4_CONSOLE_QUEUE_ONLY === "1";
  const remoteWorker = Boolean(admission);
  let stopRelay: (() => Promise<void>) | undefined;
  let worker: ReturnType<typeof configure> | undefined;
  const getWorker = () => worker ??= configure().catch(error => { worker = undefined; throw error; });
  async function configure() {
    if (queueOnly && !admission) throw new Error("This Console cannot execute workflows locally.");
    if (!admission && !env.TF4_WORKER_EXECUTOR) await preflightCrossplane();
    const esb = new DbosEsb();
    registerWorkerSmoke(esb, runsRoot, process.env.TF4_WORKER_FAKE_IMAGE);
    const replay = configuredRuntimeReplay(verifier);
    const verifyRuntimeReplay = replay && withReplaySetting(replay, id => withClient(async client => {
      const [row] = await client.listWorkflows({ workflowIDs: [id], workflowName: runWorkflowName, loadInput: true, loadOutput: false });
      return row?.input;
    }));
    const workflow = registerRunWorkflow(esb, { repo, runsDir: runsRoot, seedDirectory: verifier?.seedDirectory,
      buildCandidateImage: configuredVerifyBuilder(runsRoot, verifier),
      verifyDeployment: configuredVerifyDeployment(runsRoot, verifier), verifyRuntimeReplay,
      agentFor: (_id, runDir, budgets, agent, assets, modelOverrides) =>
        new BudgetedAgent(new CrossplaneAgent({ runsRoot, runDir, ...agent, assets, modelOverrides,
          wavePatchImage: process.env.TF4_WAVE_PATCH_IMAGE }), path.join(runDir, "receipts"), budgets),
      blocksFor: (_id, runDir, agent, assets) => new CrossplaneBlocks({ runsRoot, runDir, ...agent, assets, runtime: "validator-browser" }),
    });
    const twin = registerTwinGeneration(esb, { repo, runsRoot, drivers, compile: compileTwinCandidate,
      agentFor: (config, runDir, assets, modelOverrides) => new BudgetedAgent(new CrossplaneAgent({ runsRoot, runDir, assets, modelOverrides,
        runtime: config.runtime, images: { [config.runtime]: config.image } }), path.join(runDir, "receipts"),
      { perTurnRawTokens: Math.max(config.rawTokenBudget, config.presentationBudget ?? 0),
        perRunRawTokens: config.rawTokenBudget * (config.slices ? config.outputs.length : 1) + 2 * (config.presentationBudget ?? 0) }),
    });
    await esb.launch();
    try { await esb.registerQueue(runQueue); }
    catch (error) { await esb.shutdown(); throw error; }
    return { esb, workflow, twin };
  }
  async function planAction(client: DBOSClient,
    action: RunAction, id: string, root: string | undefined, state: string, version: string) {
    const [row] = await client.listWorkflows({
      workflowIDs: [id], workflowName: [runWorkflowName, twinGenerationWorkflowName],
      loadInput: action === "promote", loadOutput: false,
    });
    if (!row || row.status !== state) return;
    if (action === "resume") {
      if (row.status === "SUSPENDED") return { kind: action, applicationVersion: row.applicationVersion } as const;
      return;
    }
    if (!root || !["ERROR", "SUCCESS"].includes(state)) return;
    const next = `${id.slice(0, 70)}-${action}-${version.slice(0, 16)}`;
    const oldPath = await lstat(path.join(runsRoot, next)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return;
      throw error;
    });
    if (oldPath || (await client.listWorkflows({ workflowIDs: [next], loadInput: false, loadOutput: false })).length) return;
    const steps = await client.listWorkflowSteps(id);
    if (!steps) return;
    const target = path.join(root, "target");
    if (action === "retry") {
      const revision = await readNfrRevision(root);
      const plan = revision && await readPlanV2(root, revision).catch(() => undefined);
      if (revision && !plan) return;
      const startStep = enterpriseRetryStep(row.workflowName, row.status, steps);
      if (startStep !== undefined) {
        if (!cleanRetryTarget(target)) return;
        const toVersion = remoteWorker ? env.TF4_WORKER_VERSION : (await getWorker()).esb.applicationVersion();
        if (!toVersion) return;
        const checkpoint = steps.find(step => step.functionID === startStep);
        if (row.applicationVersion === toVersion || (plan && row.applicationVersion && checkpoint &&
            await provedEnterpriseRewind(root, { runId: id, fromVersion: row.applicationVersion, toVersion,
              checkpoint: startStep, checkpointName: checkpoint.name, candidate: git(target, ["rev-parse", "HEAD"]),
              planSha256: plan.sha256, ledgerSha256: plan.ledgerSha256,
              journalSha256: rewindJournalDigest(steps, startStep) })))
          return { kind: "enterprise-retry", startStep } as const;
        return;
      }
      if (legacyBlockedBeforeGeneration(row.workflowName, row.status, steps))
        return { kind: action, next, blockedVersion: row.applicationVersion } as const;
      if (await retryProvenance(repo, target, row.workflowName, row.status, steps)) return { kind: action, next } as const;
      return;
    }
    if (row.workflowName !== twinGenerationWorkflowName ||
      !steps.some(step => (step.name === "twin:fixture-preflight" && step.output === false) ||
        (step.name === "twin:promote" && step.error)) ||
      !await promotionProvenance(target, steps)) return;
    const files = await promotionFiles(repo, row.input?.[0]);
    if (!files || files.options?.modes.legacyRuntimeUnavailable) return;
    const project = await loadTwinProject(files.projectFile);
    if (!project.deployment.driver || !drivers?.has(project.deployment.driver) ||
      project.deployment.fixtureRequirements.some(key => !process.env[key])) return;
    return { kind: action, next, files } as const;
  }
  return {
    async confirmSourceOnly(id: string, by: string, version: string) {
      await withClient(client => client.send(id, { confirmed: true, by }, sourceOnlyTopic, `source-only:${version}`));
    },
    async confirmDeferredPhase(id: string, by: string, version: string, topic: string) {
      await withClient(client => client.send(id, { by }, topic, `${topic}:${version}`));
    },
    async launchWorker(dedicated = false) {
      if (remoteWorker && !dedicated) return;
      const { esb } = await getWorker();
      if (admission) stopRelay ??= relayAdmission(admission.coordinator, esb.applicationVersion(), client =>
        agentCapacityAvailable(admission.coordinator, admission.namespaces, kubectl, client));
    },
    queued: () => admission?.coordinator.queued(),
    waiting: (id: string) => admission?.coordinator.waiting(id),
    async start(profile: Pick<Profile, "kind" | "project" | "playbook" | "candidateRun" | "reuse">, options?: TwinRunOptions) {
      await verifyAgentEgressDns(env.TF4_AGENT_EGRESS_DNS);
      const worker = queueOnly || admission ? undefined : await getWorker();
      const project = await (profile.kind === "twin" ? loadTwinProject(profile.project) : loadProject(profile.project));
      const id = `${project.name}-${Date.now()}${admission ? `-${randomUUID().slice(0, 8)}` : ""}`;
      const args = { runId: id, projectFile: profile.project, playbookFile: profile.playbook, agentId: options?.agentId ?? "codex", options };
      const conversion = { ...args, options: profile.kind === "conversion" ? newRunOptions.optional().parse(options) : undefined, reuse: profile.reuse };
      const input = profile.kind === "twin" ? { ...args, candidateRun: profile.candidateRun } : conversion;
      const workflowName = profile.kind === "twin" ? twinGenerationWorkflowName : runWorkflowName;
      if (admission) await admission.coordinator.queue({ id, project: project.name, workflow: workflowName, input });
      else if (worker) {
        if (profile.kind === "twin") await worker.esb.start(worker.twin, id, input, runQueue);
        else await worker.esb.start(worker.workflow, id, conversion, runQueue);
      } else {
        await withClient(client => client.enqueue({
          workflowName,
          workflowID: id, queueName: runQueue, appVersion: env.TF4_WORKER_VERSION,
        }, { ...input, workerPreflight: true }));
      }
      return id;
    },
    approve: (id: string, gate: string, approval: Approval, version: string) =>
      withClient(client => client.send(id, approval, approvalTopic(gate), `console:${id}:${version}`)),
    async availableActions(id: string, root: string | undefined, state: string, version: string) {
      const candidates: RunAction[] = state === "SUSPENDED" ? ["resume"] :
        root && ["ERROR", "SUCCESS"].includes(state) ? ["retry", "promote"] : [];
      if (!candidates.length) return [];
      return withClient(async client => (await Promise.all(candidates.map(async action => {
        const plan = await planAction(client, action, id, root, state, version);
        if (plan && (!remoteWorker || plan.kind === "resume" && plan.applicationVersion === env.TF4_WORKER_VERSION ||
          plan.kind === "enterprise-retry" || admission && plan.kind === "promote")) return action;
      })))
        .filter(action => action !== undefined));
    },
    async action(action: Exclude<RunAction, "source-only" | "start-deferred-parity" | "attest-sign-in">, id: string, root: string | undefined, state: string, version: string) {
      return withClient(async client => {
        const plan = await planAction(client, action, id, root, state, version);
        if (!plan) return;
        const worker = remoteWorker ? undefined : await getWorker();
        const applicationVersion = remoteWorker ? env.TF4_WORKER_VERSION : worker?.esb.applicationVersion();
        if (plan.kind === "resume") {
          if (!applicationVersion || plan.applicationVersion !== applicationVersion || !await planAction(client, action, id, root, state, version)) return;
          await client.resumeWorkflow(id, { queueName: runQueue });
          return { id };
        }
        if (plan.kind === "enterprise-retry") {
          if (!applicationVersion) return;
          await client.rewindWorkflow(id, { startStep: plan.startStep, queueName: runQueue, applicationVersion });
          return { id };
        }
        const { next } = plan;
        if (plan.kind === "retry") {
          if (remoteWorker || "blockedVersion" in plan && plan.blockedVersion === applicationVersion) return;
          await client.forkWorkflow(id, 0, { newWorkflowID: next, applicationVersion, queueName: runQueue });
          return { id: next, parentRun: id };
        }
        const input = { ...plan.files, runId: next, candidateRun: id, agentId: "codex" };
        if (admission) {
          const project = await loadTwinProject(plan.files.projectFile);
          await admission.coordinator.queue({ id: next, project: project.name, workflow: twinGenerationWorkflowName, input });
        } else if (worker) await worker.esb.start(worker.twin, next, input, runQueue);
        else return;
        return { id: next };
      });
    },
    async shutdown() { await stopRelay?.(); if (worker) await (await worker).esb.shutdown(); await admission?.close(); },
  };
}

const runInput = z.object({ playbookFile: z.string(), projectFile: z.string().optional(), runBudget: z.number().positive().optional(), candidateRun: runId.optional().catch(undefined) });
const workflowProject = (repo: string, file?: string) =>
  file ? /^projects\/([a-z][a-z0-9-]{0,39})\.yaml$/.exec(path.relative(repo, path.resolve(repo, file)))?.[1] : undefined;

/** Returns workflows. */
export async function workflows(repo: string) {
  return withClient(async client => (await client.listWorkflows({ workflowName: [runWorkflowName, twinGenerationWorkflowName], limit: 100, sortDesc: true,
    loadInput: true, loadOutput: false })).map(row => ({
    id: row.workflowID, state: row.status, at: new Date(row.createdAt).toISOString(),
    project: workflowProject(repo, runInput.safeParse(row.input?.[0]).data?.projectFile),
  })));
}

/** Returns timeline. */
export async function timeline(repo: string, id: string) {
  return withClient(async client => {
    const [row] = await client.listWorkflows({ workflowName: [runWorkflowName, twinGenerationWorkflowName], workflowIDs: [id], loadInput: true, loadOutput: false, limit: 1 });
    if (!row) return;
    const steps = await client.listWorkflowSteps(id, { limit: 300 });
    const input = runInput.safeParse(row.input?.[0]);
    const configuration = input.success ? await containedFile(repo, path.relative(repo, input.data.playbookFile)) : undefined;
    const playbook = configuration ? await loadPlaybook(configuration).catch(() => undefined) : undefined;
    const twin = configuration && !playbook ? await loadTwinPlaybook(configuration).catch(() => undefined) : undefined;
    const project = workflowProject(repo, input.data?.projectFile);
    return {
      state: row.status, workflowName: row.workflowName, playbookId: playbook?.id ?? twin?.id,
      ...(project ? { project } : {}),
      ...(row.forkedFrom ? { parentRun: row.forkedFrom } : {}),
      ...(row.workflowName === twinGenerationWorkflowName && input.success && input.data.candidateRun ? { candidateRun: input.data.candidateRun } : {}),
      started: row.createdAt, finished: row.completedAt, retries: row.recoveryAttempts,
      budget: input.success ? input.data.runBudget ?? playbook?.budgets.perRunRawTokens ??
        (twin?.generation && twin.generation.rawTokenBudget * (twin.generation.slices ? twin.generation.outputs.length : 1) +
          2 * (twin.presentationArchitecture?.rawTokenBudget ?? 0)) : undefined,
      steps: steps?.map(step => ({
        id: step.functionID, name: step.name, failed: Boolean(step.error),
        started: step.startedAtEpochMs, finished: step.completedAtEpochMs,
      })) ?? [],
    };
  });
}
