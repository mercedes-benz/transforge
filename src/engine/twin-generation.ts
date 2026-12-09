// Implements twin generation.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { cp, lstat, mkdir, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { twinPromotionDecision } from "../../modules/decision-rules/index.ts";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { configRevision } from "./provenance.ts";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import type { Agent } from "../agents/agent.ts";
import { recordRunAssets } from "../agents/asset-receipt.ts";
import { activeAgent, promptReference, readRunAssets, recordedPlaybook, renderPrompt, type ReceiptAsset } from "../agents/assets.ts";
import { admittedWorkflow } from "../agents/cluster-admission.ts";
import type { Esb } from "../esb/index.ts";
import { defaultDatabaseUrl } from "../esb/dbos.ts";
import { devLocalReceipt } from "./dev-local-receipt.ts";
import { git, writeJson } from "./fsutil.ts";
import { legacyUnavailableReason, models, type TwinRunOptions } from "./run-options.ts";
import { runWorkerPreflight } from "./run-setup.ts";
import { checkTwinContract } from "./twin-contract.ts";
import type { TwinRuntimeContract } from "./twin-contract.ts";
import { approvedForm } from "../project/legacy-auth.ts";
import { documentTwin, readTwinGeneration, recordTwinGeneration } from "./twin-evidence.ts";
import { salvageTwinGraph } from "./twin-schema-salvage.ts";
import { readArchitectureGraph, writeArchitecture } from "./twin-architecture.ts";
import { presentArchitecture } from "./twin-architecture-presentation.ts";
import { loadTwinProject, type twinProjectSchema } from "./twin-project.ts";

export { loadTwinProject, twinProjectSchema } from "./twin-project.ts";

/** Defines twin Generation Workflow Name. */
export const twinGenerationWorkflowName = "tf4.twin-generate";
type Args = { runId: string; projectFile: string; playbookFile: string; candidateRun?: string; agentId?: string; options?: TwinRunOptions;
  workerPreflight?: boolean; clusterAdmitted?: boolean };
type Generation = Omit<NonNullable<Awaited<ReturnType<typeof loadTwinPlaybook>>["generation"]>, "runtime"> &
  { runtime: string; presentationBudget?: number };
export function twinGenerationConfig(playbook: Awaited<ReturnType<typeof loadTwinPlaybook>>, assets: ReceiptAsset[] | undefined): Generation {
  if (!playbook.generation) throw new Error("The twin playbook has no generation contract.");
  const selected = activeAgent(assets);
  return { ...playbook.generation, ...(selected?.image && { runtime: selected.runtime, image: selected.image }),
    ...(playbook.presentationArchitecture && { presentationBudget: playbook.presentationArchitecture.rawTokenBudget }) };
}
/** Describes twin Candidate. */
export type TwinCandidate = Args & { runDir: string; targetRoot: string; sourceRoot: string; commit: string; runtimeContract?: TwinRuntimeContract; assets?: ReceiptAsset[];
  legacyForm?: { url: string; secretName: string } };
type Candidate = TwinCandidate;
type Gate = { fhir: boolean; roles: boolean; database: boolean; browser: boolean; lookAndFeel?: boolean };
const candidateRunId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/);
const candidateReceipt = z.object({ runId: candidateRunId, commit: z.string().regex(/^[a-f0-9]{40}$/) });
/** Describes twin Candidate Driver. */
export type TwinCandidateDriver = {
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

async function inspectOutput(root: string) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || /^\.env(?:\.|$)/.test(entry.name))
      throw new Error("Generated output contains a prohibited workspace file.");
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) await inspectOutput(full);
    else if (!entry.isFile()) throw new Error("Generated output must contain only regular files and directories.");
  }
}

/** Register Twin Generation. */
export function registerTwinGeneration(esb: Esb, deps: {
  repo: string; runsRoot: string; agentFor(config: Generation, runDir: string, assets?: ReceiptAsset[],
    modelOverrides?: Pick<TwinRunOptions, "primary" | "secondary">): Agent; driver?: TwinCandidateDriver;
  drivers?: ReadonlyMap<string, TwinCandidateDriver>;
  compile?(candidate: Candidate): Promise<boolean>; preflight?(): Promise<void>;
  snapshotAssets?: typeof recordRunAssets; saveGraph?: PostgresGraph["save"];
  salvage?: typeof salvageTwinGraph;
}) {
  return esb.register(twinGenerationWorkflowName, admittedWorkflow(async (input: Args) => {
    const args = { ...input, runId: esb.workflowId?.() ?? input.runId };
    if (args.workerPreflight) await runWorkerPreflight(esb, deps.preflight);
    if (args.options && (args.options.primary !== models.primary || args.options.secondary !== models.secondary))
      throw new Error("Twin generation and validation require the configured primary and secondary models.");
    const assets = args.agentId ? await esb.step("assets:snapshot", async () =>
      (deps.snapshotAssets ?? recordRunAssets)(args.runId, await readRunAssets(deps.repo, args.playbookFile, args.agentId!))) : undefined;
    const project = await loadTwinProject(args.projectFile);
    const unavailable = legacyUnavailableReason.optional().parse(args.options?.modes.legacyRuntimeUnavailable);
    const driver = project.deployment.driver ? deps.drivers?.get(project.deployment.driver) : deps.driver;
    if (!unavailable && project.legacyAuth && (!driver?.formAuth || !approvedForm(project, process.env) ||
        process.env.TF4_TWIN_GATE_EXECUTOR !== "kubernetes" ||
        (args.options && args.options.oldApplicationUrl !== project.oldApplicationUrl)))
      throw new Error("The legacy form credential binding is not approved for this Kubernetes validation.");
    const playbook = await loadTwinPlaybook(args.playbookFile, recordedPlaybook(deps.repo, args.playbookFile, assets));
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
    const present = (side: "baseline" | "candidate") => {
      const budget = config.presentationBudget;
      if (budget && assets) return esb.step(`twin:architecture-presentation-${side}`,
        () => presentArchitecture(runDir, side, budget, getAgent(), assets));
    };
    const status = (state: string, extra: object = {}) => writeJson(path.join(runDir, "status.json"),
      { runId: args.runId, state, at: new Date().toISOString(), ...extra, ...devLocalReceipt,
        ...(unavailable && { legacyRuntimeUnavailable: unavailable }) });
    const generate = async () => {
      await esb.step("twin:prepare", async () => {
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
        await status("generating");
        return { revision };
      });
      const salvaged = args.options?.modes.salvageAndDomainGraph === true;
      const graphFile = path.join(runDir, "schema-graph.json");
      if (salvaged) await esb.step("twin:salvage-schema", async () => {
        const graph = await (deps.salvage ?? salvageTwinGraph)(playbook.salvage, source, project.sourceRoot, runDir);
        await writeJson(graphFile, graph);
        if (deps.saveGraph) await deps.saveGraph(args.runId, graph);
        else await new PostgresGraph(defaultDatabaseUrl).save(args.runId, graph);
        return { tables: graph.nodes.length, relations: graph.links.length };
      });
      await esb.step("twin:architecture-baseline", async () => writeArchitecture(runDir, source, {
        side: "baseline", revision: project.source.commit, assets, graph: salvaged ? await readArchitectureGraph(graphFile) : undefined,
      }));
      const slices = config.slices;
      const agent = getAgent();
      for (const output of slices ? config.outputs : [undefined]) {
        const label = output ? `generate-${output}` : "generate";
        await esb.step(`twin:${label}`, async () => {
          const workspace = output ? path.join(runDir, label) : targetRoot;
          if (output) await mkdir(workspace, { recursive: true });
          const prompt = await twinPrompt(playbook.title, config, project, output, assets);
          await agent.run({ label, modelSlot: "primary", cwd: workspace, prompt, inputs: { source: evidence, ...(output ? { prior: targetRoot } : {}) } },
            { perTurnRawTokens: config.rawTokenBudget });
          if (output) {
            const entries = await readdir(workspace, { withFileTypes: true });
            if (entries.length !== 1 || entries[0]?.name !== output || !entries[0].isDirectory())
              throw new Error("Generated slice wrote outside its output root.");
            await inspectOutput(workspace);
            await cp(path.join(workspace, output), path.join(targetRoot, output), { recursive: true });
          }
        });
      }
      const commit = await esb.step("twin:record-candidate", async () => {
        const dirs = await readdir(targetRoot, { withFileTypes: true });
        if (dirs.length !== config.outputs.length || dirs.some(entry => !entry.isDirectory() || !config.outputs.includes(entry.name)))
          throw new Error("Generated checkout does not match the allowed output roots.");
        await inspectOutput(targetRoot);
        git(targetRoot, ["init", "--initial-branch=candidate"]);
        git(targetRoot, ["add", "--", ...config.outputs]);
        git(targetRoot, ["commit", "-m", "tf4: generated candidate"]);
        const commit = git(targetRoot, ["rev-parse", "HEAD"]);
        await recordTwinGeneration(runDir, args.runId, commit, args.options?.modes.salvageAndDomainGraph === true);
        return commit;
      });
      await present("baseline");
      return commit;
    };
    const previous = args.candidateRun;
    const commit = previous ? await esb.step("twin:restore-candidate", async () => {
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
    }) : await generate();
    const validationSource = previous ? path.join(deps.runsRoot, previous, "source") : source;
    const candidate: Candidate = { ...args, assets, runDir, targetRoot, sourceRoot: path.join(validationSource, project.sourceRoot), commit,
      runtimeContract: project.runtimeContract,
      ...(!unavailable && project.legacyAuth && project.oldApplicationUrl && {
        legacyForm: { url: project.oldApplicationUrl, secretName: project.legacyAuth.secretName },
      }) };
    const blocked = unavailable ? { status: "blocked", reason: `legacy runtime unavailable (${unavailable})`, passed: false } : undefined;
    const targetOnlyReceipt = (targetBrowser: string) => writeJson(path.join(runDir, "receipts", "target-only.json"), {
      commit, targetBrowser, legacyBrowser: blocked, parity: blocked, promotion: blocked,
      legacyReadiness: { skipped: true, reason: blocked?.reason }, legacyRoles: { skipped: true, reason: blocked?.reason },
    });
    if (blocked) await esb.step("twin:legacy-unavailable", async () => {
      await writeJson(path.join(runDir, "parity.json"), { ...blocked, rounds: [[
        { id: "legacy-browser", ...blocked }, { id: "legacy-vs-target", ...blocked },
      ]] });
      await targetOnlyReceipt("not-run");
      return blocked;
    });
    const compile = driver?.compile ?? deps.compile;
    const recordArchitecture = () =>
      esb.step("twin:architecture-candidate", () => writeArchitecture(runDir, targetRoot, {
        side: "candidate", revision: commit, contract: project.runtimeContract,
      }));
    if (compile) {
      const passed = await esb.step("twin:compile", async () => {
        await status("compiling", { commit, candidateRun: previous });
        return compile(candidate);
      });
      if (!passed) {
        await esb.step("twin:compile-failed", () => status("compile-failed", { commit, candidateRun: previous }));
        await recordArchitecture();
        return { commit, promoted: false };
      }
    }
    await recordArchitecture();
    await present("candidate");
    if (project.runtimeContract && compile) {
      const contract = project.runtimeContract;
      const passed = await esb.step("twin:contract", async () => {
        const result = await checkTwinContract(targetRoot, contract);
        await writeJson(path.join(runDir, "contract.json"), result);
        if (!result.passed) await status("contract-failed", { commit, failures: result.failures });
        return result.passed;
      });
      if (!passed) return { commit, promoted: false };
    }
    const ready = await esb.step("twin:fixture-preflight", async () => {
      const missing = project.deployment.fixtureRequirements.filter(key => !process.env[key]);
      if (missing.length || !driver || !compile || (unavailable && !driver.validateTarget)) {
        await status("blocked", { commit, candidateRun: previous, missing, driverConfigured: Boolean(driver) });
        return false;
      }
      return true;
    });
    if (!ready || !driver) return { commit, promoted: false };
    const validateTarget = driver.validateTarget;
    if (blocked && validateTarget) {
      const verdict = await esb.step("twin:validate-target", () => validateTarget.call(driver, candidate));
      await esb.step("twin:promotion-blocked", async () => {
        await targetOnlyReceipt(verdict.browser ? "passed" : "failed");
        await status(verdict.browser ? "candidate-only" : "target-validation-failed", { commit, reason: blocked.reason });
        return blocked;
      });
      return { commit, promoted: false };
    }
    const parity = await esb.step("twin:validate", async () => {
      const verdict = await driver.validate(candidate);
      const visualPassed = !args.options?.modes.sameLookAndFeel || verdict.lookAndFeel === true;
      return { ...verdict, allowPromotion: visualPassed && await twinPromotionDecision(verdict) };
    });
    if (playbook.documentation) await esb.step("twin:documentation", () => documentTwin({
      config: playbook.documentation!, runDir, runId: args.runId, title: playbook.title, commit, candidateRun: previous,
    }));
    const visualPassed = !args.options?.modes.sameLookAndFeel || parity.lookAndFeel === true;
    if (!visualPassed || !(parity.allowPromotion ?? await twinPromotionDecision(parity))) {
      const state = visualPassed && args.options?.modes.strictTwinParity === false ? "candidate-only" : "parity-failed";
      await esb.step("twin:parity-failed", () => status(state, { commit }));
      return { commit, promoted: false };
    }
    await esb.step("twin:promote", async () => {
      if (git(targetRoot, ["rev-parse", "HEAD"]) !== commit || git(targetRoot, ["status", "--porcelain", "--untracked-files=no"]))
        throw new Error("Candidate changed after generation.");
      await driver.promote(candidate);
      await status("completed", { commit });
    });
    return { commit, promoted: true };
  }));
}
