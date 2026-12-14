// Implements twin generation.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cp, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { executionPolicy } from "../config/env.ts";
import { buildTwinDomainContext } from "./twin-domain-context.ts";
import { configRevision } from "./provenance.ts";
import { loadTwinPlaybook, twinGenerationBudget } from "../../modules/twin-browser-api/playbook.ts";
import type { Agent } from "../agents/agent.ts";
import { checkpointRunAssets, restoreRunAssets, type recordRunAssets } from "../agents/asset-receipt.ts";
import { activeAgent, promptReference, readRunAssets, recordedPlaybook, renderPrompt, type ReceiptAsset } from "../agents/assets.ts";
import { admittedWorkflow } from "../agents/cluster-admission.ts";
import type { Esb } from "../esb/index.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import { devLocalReceipt } from "./dev-local-receipt.ts";
import { git, writeJson } from "./fsutil.ts";
import { legacyUnavailableReason, models, type TwinRunOptions } from "./run-options.ts";
import { runWorkerPreflight } from "./run-setup.ts";
import type { TwinRuntimeContract } from "./twin-contract.ts";
import { approvedForm } from "../project/legacy-auth.ts";
import { readTwinGeneration } from "./twin-evidence.ts";
import { evaluateTwinCandidate } from "./twin-evaluation.ts";
import { assertTwinContract, freezeTwinContract, twinContract } from "./twin-contract-freeze.ts";
import { recordGoldenMaster, type GoldenMasterObserver, type LegacyGoldenMasterContext } from "./golden-master.ts";
import { bundleId, configuredGoldenMasterStore, type GoldenMasterStore } from "./golden-master-store.ts";
import { verifyGoldenMaster } from "./golden-master-verifier.ts";
import { salvageTwinGraph } from "./twin-schema-salvage.ts";
import { offloadArchitecture, readArchitectureGraph, writeArchitecture } from "./twin-architecture.ts";
import { presentArchitecture } from "./twin-architecture-presentation.ts";
import { type twinProjectSchema } from "./twin-project.ts";
import { assertCatalogPair, readRunTwinPlaybook, readRunTwinProject } from "../project/catalog-source.ts";
import { implementTwin } from "./twin-implementation.ts";
import { trackTwinState } from "./twin-run-state.ts";
import { recordTwinDomainAnalysis, recordTwinSourceAnalysis, runTwinTaskIterations, type TwinTaskPlan } from "./twin-task-plan.ts";

export { loadTwinProject, twinProjectSchema } from "./twin-project.ts";

/** Defines twin Generation Workflow Name. */
export const twinGenerationWorkflowName = "tf4.twin-generate";
export type TwinGenerationArgs = { runId: string; projectFile: string; playbookFile: string; candidateRun?: string; agentId?: string; options?: TwinRunOptions;
  workerPreflight?: boolean; clusterAdmitted?: boolean; durableTwinState?: boolean; contractReview?: boolean };
type Args = TwinGenerationArgs;
type Generation = Omit<NonNullable<Awaited<ReturnType<typeof loadTwinPlaybook>>["generation"]>, "runtime"> &
  { runtime: string; presentationBudget?: number; maxIterations?: number };
export function twinBudgets(config: Generation) {
  const domainTokens = process.env.TF4_TWIN_DOMAIN_CARDS === "1" ? executionPolicy().limits.domainContextTokens : 0;
  return { perTurnRawTokens: Math.max(config.rawTokenBudget, config.presentationBudget ?? 0, Math.min(24_000, domainTokens)),
    perRunRawTokens: twinGenerationBudget(config, config.presentationBudget, config.maxIterations) + domainTokens };
}
export function twinGenerationConfig(playbook: Awaited<ReturnType<typeof loadTwinPlaybook>>, assets: ReceiptAsset[] | undefined): Generation {
  if (!playbook.generation) throw new Error("The twin playbook has no generation contract.");
  const selected = activeAgent(assets);
  return { ...playbook.generation, ...(selected?.image && { runtime: selected.runtime, image: selected.image }),
    maxIterations: playbook.taskPlanning?.maxIterations,
    ...(playbook.presentationArchitecture && { presentationBudget: playbook.presentationArchitecture.rawTokenBudget }) };
}
/** Describes twin Candidate. */
export type TwinCandidate = Args & { runDir: string; targetRoot: string; sourceRoot: string; commit: string; runtimeContract?: TwinRuntimeContract; assets?: ReceiptAsset[];
  legacyForm?: { url: string; secretName: string } };
type Candidate = TwinCandidate;
type Gate = { fhir: boolean; roles: boolean; database: boolean; browser: boolean; lookAndFeel?: boolean; legacyBlocked?: boolean };
const candidateRunId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/);
const candidateReceipt = z.object({ runId: candidateRunId, commit: z.string().regex(/^[a-f0-9]{40}$/) });
/** Describes twin Candidate Driver. */
export type TwinCandidateDriver = {
  goldenMaster?: {
    environment: "synthetic-local" | "synthetic-kind";
    captureLegacy: GoldenMasterObserver<LegacyGoldenMasterContext>;
    observeCandidate: GoldenMasterObserver<Pick<Candidate, "runDir" | "targetRoot" | "commit">>;
  };
  formAuth?: true;
  compile(candidate: Candidate): Promise<boolean>;
  validate(candidate: Candidate): Promise<Gate>;
  validateTarget?(candidate: Candidate): Promise<{ browser: boolean }>;
  promote(candidate: Candidate): Promise<void>;
};

/** Returns twin Prompt. */
export async function twinPrompt(title: string, config: Generation, project: z.infer<typeof twinProjectSchema>,
  output?: string, assets?: ReceiptAsset[]) {
  return renderPrompt("twin-generation", {
    title, scope: await promptReference(config.scope, assets),
    slice: output ? await promptReference(config.slices![output]!, assets) : null,
    pins: Object.entries(project.dependencyPins ?? {}).map(([name, version]) => ({ name, version })),
    contract: project.runtimeContract ? JSON.stringify(project.runtimeContract, null, 2) : null,
    outputs: output ?? config.outputs.join(", "), files: project.sourceFiles,
  }, assets);
}

/** Register Twin Generation. */
export function registerTwinGeneration(esb: Esb, deps: {
  repo: string; runsRoot: string; agentFor(config: Generation, runDir: string, assets?: ReceiptAsset[],
    modelOverrides?: Pick<TwinRunOptions, "primary" | "secondary">): Agent; driver?: TwinCandidateDriver;
  drivers?: ReadonlyMap<string, TwinCandidateDriver>;
  compile?(candidate: Candidate): Promise<boolean>; preflight?(): Promise<void>;
  snapshotAssets?: typeof recordRunAssets; saveGraph?: PostgresGraph["save"];
  salvage?: typeof salvageTwinGraph;
  goldenMasterStore?(runDir: string): GoldenMasterStore;
}) {
  return esb.register(twinGenerationWorkflowName, admittedWorkflow(async (input: Args) => {
    const args = { ...input, runId: esb.workflowId?.() ?? input.runId };
    const tracker = trackTwinState(esb, args.runId, args.durableTwinState);
    await tracker.stage("analyse", "running");
    const execute = async () => {
    if (args.workerPreflight) await runWorkerPreflight(esb, deps.preflight);
    if (args.options && (args.options.primary !== models.primary || args.options.secondary !== models.secondary))
      throw new Error("Twin generation and validation require the configured primary and secondary models.");
    assertCatalogPair(args.projectFile, args.playbookFile);
    const assets = args.agentId ? await restoreRunAssets(args.runId, await esb.step("assets:snapshot", () =>
      checkpointRunAssets(args.runId, () => readRunAssets(deps.repo, args.playbookFile, args.agentId!), deps.snapshotAssets))) : undefined;
    const project = await readRunTwinProject(args.projectFile);
    const unavailable = legacyUnavailableReason.optional().parse(args.options?.modes.legacyRuntimeUnavailable);
    const driver = project.deployment.driver ? deps.drivers?.get(project.deployment.driver) : deps.driver;
    if (!unavailable && project.legacyAuth && (!driver?.formAuth || !approvedForm(project, process.env) ||
        process.env.TF4_TWIN_GATE_EXECUTOR !== "kubernetes" ||
        (args.options && args.options.oldApplicationUrl !== project.oldApplicationUrl)))
      throw new Error("The legacy form credential binding is not approved for this Kubernetes validation.");
    const playbook = await readRunTwinPlaybook(args.playbookFile, recordedPlaybook(deps.repo, args.playbookFile, assets));
    if (unavailable && !playbook.allowUnavailableLegacyRuntime)
      throw new Error("The playbook does not allow validation without the legacy runtime.");
    if (unavailable && !args.options?.modes.salvageAndDomainGraph)
      throw new Error("Legacy runtime unavailable requires schema salvage.");
    if (unavailable && (args.options?.modes.sourceOnly || args.options?.modes.deferParity ||
        args.options?.modes.liveReplay || args.options?.operator?.authMode === "interactive-novnc"))
      throw new Error("Legacy runtime unavailable cannot be combined with legacy-dependent modes.");
    const config = twinGenerationConfig(playbook, assets);
    const runDir = path.join(deps.runsRoot, args.runId);
    const source = path.join(runDir, "source");
    const evidence = path.join(runDir, "evidence");
    const targetRoot = path.join(runDir, "target");
    let agent: Agent | undefined;
    const getAgent = () => agent ??= deps.agentFor(config, runDir, assets, models);
    const present = (side: "baseline" | "candidate", suffix = "") => {
      const budget = config.presentationBudget;
      if (budget && assets) return esb.step(`twin:architecture-presentation-${side}${suffix}`,
        () => presentArchitecture(runDir, side, budget, getAgent(), assets, suffix));
    };
    const status = (state: string, extra: object = {}) => writeJson(path.join(runDir, "status.json"),
      { runId: args.runId, state, at: new Date().toISOString(), ...extra, ...devLocalReceipt,
        ...(unavailable && { legacyRuntimeUnavailable: unavailable }) });
    const previous = args.candidateRun;
    const planning = !previous && playbook.taskPlanning || undefined;
    const salvaged = args.options?.modes.salvageAndDomainGraph === true;
    const graphFile = path.join(runDir, "schema-graph.json");
    const prepare = async () => {
      const prepared = await esb.step("twin:prepare", async () => {
        const revision = configRevision(deps.repo);
        await mkdir(evidence, { recursive: true });
        await mkdir(targetRoot);
        git(runDir, ["clone", "--no-checkout", "--", path.join(deps.repo, project.source.repo), source]);
        git(source, ["checkout", "--detach", project.source.commit]);
        for (const file of project.sourceFiles) {
          const from = path.join(source, file), to = path.join(evidence, file);
          if (await realpath(from) !== from || !(await lstat(from)).isFile())
            throw new Error("A declared source input is not a regular file in the pinned checkout.");
          await mkdir(path.dirname(to), { recursive: true });
          await cp(from, to);
        }
        if (!planning && !args.contractReview) await status("generating");
        return { revision, analysis: planning ? await recordTwinSourceAnalysis(runDir, source, project.source.commit, project.sourceFiles.length) : undefined };
      });
      await tracker.stage("analyse", "passed");
      if (salvaged) await tracker.stage("salvage", "running");
      if (salvaged) await esb.step("twin:salvage-schema", async () => {
        const graph = await (deps.salvage ?? salvageTwinGraph)(playbook.salvage, source, project.sourceRoot, runDir);
        await writeJson(graphFile, graph);
        if (deps.saveGraph) await deps.saveGraph(args.runId, graph);
        else await new PostgresGraph(databaseUrlFromEnv()).save(args.runId, graph);
        return { tables: graph.nodes.length, relations: graph.links.length };
      });
      await tracker.stage("salvage", salvaged ? "passed" : "skipped");
      if (prepared.analysis) await tracker.stage("analyse-domains", "running");
      const analysis = prepared.analysis && await esb.step("twin:analyse-domains", async () =>
        recordTwinDomainAnalysis(runDir, prepared.analysis!, salvaged ? await readArchitectureGraph(graphFile) : undefined));
      await tracker.stage("analyse-domains", analysis ? "passed" : "skipped");
      await tracker.stage("architecture", "running");
      const architecture = await esb.step("twin:architecture-baseline", async () => {
        const result = await writeArchitecture(runDir, source, { side: "baseline", revision: project.source.commit,
          assets, graph: salvaged ? await readArchitectureGraph(graphFile) : undefined });
        await offloadArchitecture(runDir, args.runId, "baseline");
        return result;
      });
      await tracker.stage("architecture", "passed");
      return { analysis, architecture };
    };
    let approvedContract: string | undefined;
    let baselineId: string | undefined;
    const { maxParallelAgentRuns } = executionPolicy().limits;
    const parallel = maxParallelAgentRuns > 1 && Boolean(config.slices) && config.outputs.length > 1;
    if (parallel && !previous && !args.clusterAdmitted)
      throw new Error("Parallel twin generation requires cluster admission.");
    const reviewed = (args.contractReview || playbook.goldenMaster || parallel) ? twinContract(project, playbook) : undefined;
    const goldenMasterStore = (dir: string) => (deps.goldenMasterStore ?? configuredGoldenMasterStore)(dir);
    const generate = async (plan?: TwinTaskPlan) => {
      if (reviewed && !approvedContract) {
        approvedContract = await freezeTwinContract(esb, runDir, args.runId, reviewed, status,
          () => tracker.stage("generated-tasks", "waiting_approval", plan?.iteration));
        if (plan) await tracker.stage("generated-tasks", "passed", plan.iteration);
        if (playbook.goldenMaster && !unavailable) baselineId = await esb.step("twin:golden-master-record", async () => {
          const adapter = driver?.goldenMaster;
          if (args.options?.operator?.computeProfile === "cloud-burst" ||
            (adapter?.environment !== "synthetic-local" && adapter?.environment !== "synthetic-kind"))
            throw new Error("Golden Master requires a configured synthetic legacy fixture observer.");
          const contract = await assertTwinContract(runDir, args.runId, approvedContract!);
          const samples = await adapter.captureLegacy({ runId: args.runId, sourceRoot: path.join(source, project.sourceRoot) }, contract);
          const digest = await recordGoldenMaster(goldenMasterStore(runDir), contract, samples);
          await writeJson(path.join(runDir, "receipts", "golden-master.json"), { version: 1, digest });
          return digest;
        });
      }
      if (!plan) await tracker.stage("generated-tasks", "skipped");
      await tracker.stage("implement", "running", plan?.iteration);
      const commit = await implementTwin({ esb, agent: getAgent(), runDir, targetRoot, sourceEvidence: evidence, runId: args.runId,
        salvaged, outputs: config.outputs, sliced: Boolean(config.slices), budget: config.rawTokenBudget, plan,
        approvedContract, contractRequired: !!reviewed, maxParallelAgentRuns,
        domainContext, implementing: plan || approvedContract ? () => status("generating") : undefined,
        prompt: output => twinPrompt(playbook.title, config, project, output, assets) });
      if (!plan || plan.iteration === 1) await present("baseline");
      await tracker.stage("implement", "passed", plan?.iteration);
      return commit;
    };
    const restore = (previous: string) => esb.step("twin:restore-candidate", async () => {
      const old = path.join(deps.runsRoot, candidateRunId.parse(previous));
      if (await realpath(old) !== old || !previous.startsWith(`${project.name}-`))
        throw new Error("The previous run is not a candidate for this project.");
      const recorded = candidateReceipt.parse(JSON.parse(await readFile(path.join(old, "status.json"), "utf8")));
      if (recorded.runId !== previous || git(path.join(old, "source"), ["rev-parse", "HEAD"]) !== project.source.commit)
        throw new Error("The previous run does not match this project's pinned source.");
      await readTwinGeneration(old, previous, recorded.commit);
      await mkdir(runDir);
      git(runDir, ["clone", "--no-local", "--no-checkout", "--", path.join(old, "target"), targetRoot]);
      git(targetRoot, ["checkout", "--detach", recorded.commit]);
      await cp(path.join(old, "evidence"), evidence, { recursive: true });
      return recorded.commit;
    });
    const evaluate = (commit: string, iteration?: number) => evaluateTwinCandidate({ esb, args, runDir, source, targetRoot,
      runsRoot: deps.runsRoot, fallbackCompile: deps.compile, project, playbook, driver, assets, unavailable, previous,
      status, present, commit, iteration, tracker, offline: playbook.goldenMaster && reviewed ? () => {
        const adapter = driver?.goldenMaster;
        return verifyGoldenMaster(goldenMasterStore(previous ? path.join(deps.runsRoot, previous) : runDir), baselineId, reviewed,
          args.options?.operator?.computeProfile !== "cloud-burst" &&
            (adapter?.environment === "synthetic-local" || adapter?.environment === "synthetic-kind") ?
            () => adapter.observeCandidate({ runDir, targetRoot, commit }, reviewed) : undefined);
      } : undefined });
    if (previous) {
      const commit = await restore(previous);
      if (playbook.goldenMaster) baselineId = await esb.step("twin:golden-master-reference", async () => {
        const file = path.join(deps.runsRoot, previous, "receipts", "golden-master.json");
        try {
          if (await realpath(file) !== file || !(await lstat(file)).isFile() || (await lstat(file)).size > 1024) return;
          return z.strictObject({ version: z.literal(1), digest: bundleId }).parse(JSON.parse(await readFile(file, "utf8"))).digest;
        } catch { return undefined; }
      });
      await tracker.stage("analyse", "passed");
      for (const stage of ["salvage", "analyse-domains", "architecture", "generated-tasks", "implement"] as const)
        await tracker.stage(stage, "skipped");
      return { commit, outcome: await evaluate(commit) };
    }
    const { analysis, architecture } = await prepare();
    const domainContext = salvaged && process.env.TF4_TWIN_DOMAIN_CARDS === "1" ? await esb.step("twin:domain-context", async () =>
      buildTwinDomainContext(runDir, await readArchitectureGraph(graphFile), getAgent())) : undefined;
    if (planning && analysis) return runTwinTaskIterations({ esb, runDir, maxIterations: planning.maxIterations, analysis,
      architecture: { ...architecture, targetTables: Object.keys(project.runtimeContract?.tables ?? {}).length },
      outputs: config.outputs, sliced: Boolean(config.slices), generate, evaluate,
      planning: () => status("planning-tasks"), tracker });
    const commit = await generate();
    return { commit, outcome: await evaluate(commit) };
    };
    try {
      const { commit, outcome } = await execute();
      await tracker.finish(outcome.result, commit);
      return { commit, promoted: outcome.promoted };
    } catch (error) {
      await tracker.finish("interrupted");
      throw error;
    }
  }));
}
