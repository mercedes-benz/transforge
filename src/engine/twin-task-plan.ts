// Records evidence and bounded task iterations for twin workflows.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { copyFile, mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { TwinStateTracker } from "./twin-run-state.ts";
import type { DomainGraph } from "../../modules/graph-domain-builder/index.ts";
import type { Esb } from "../esb/index.ts";
import { gitAsync, writeJson } from "./fsutil.ts";

const label = z.string().min(1).max(240);
const count = z.number().int().nonnegative();
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const checks = z.array(label).max(40);
export const twinAnalysisSchema = z.strictObject({
  source: commit, trackedFiles: count, declaredInputs: count,
  graph: z.strictObject({ salvaged: z.boolean(), nodes: count, relationships: count,
    kinds: z.array(z.strictObject({ kind: label, count })).max(100) }),
});
export const twinTaskPlanSchema = z.strictObject({
  iteration: z.number().int().min(1).max(5), previousCommit: commit.optional(),
  previousChecks: checks, analysis: twinAnalysisSchema,
  architecture: z.strictObject({ components: count, relations: count, targetTables: count }),
  tasks: z.array(z.strictObject({ id: label, outputs: z.array(label).min(1).max(12),
    objectives: z.array(label).min(1).max(5), checks })).min(1).max(12),
});
export const twinIterationSchema = z.strictObject({
  iteration: z.number().int().min(1).max(5), commit: commit.optional(),
  result: z.enum(["promoted", "candidate-only", "failed", "blocked", "interrupted"]),
  checks, retrying: z.boolean(),
});
export const twinAnalysisFile = "twin-analysis.json";
export const twinSourceAnalysisFile = "twin-source-analysis.json";
export const twinTaskPlanFile = (iteration: number) => `twin-task-plan-${iteration}.json`;
export const twinIterationFile = (iteration: number) => `receipts/twin-iteration-${iteration}.json`;
type Analysis = z.infer<typeof twinAnalysisSchema>;
export type TwinTaskPlan = z.infer<typeof twinTaskPlanSchema>;
type Iteration = z.infer<typeof twinIterationSchema>;
export type TwinIterationOutcome = { promoted: boolean; result: Iteration["result"]; checks?: string[] };

export async function recordTwinSourceAnalysis(runDir: string, source: string, revision: string, declaredInputs: number) {
  const files = await gitAsync(source, ["ls-tree", "-rz", "--name-only", revision]);
  const data = twinAnalysisSchema.parse({ source: revision, trackedFiles: files.split("\0").filter(Boolean).length,
    declaredInputs, graph: { salvaged: false, nodes: 0, relationships: 0, kinds: [] } });
  await writeJson(path.join(runDir, twinSourceAnalysisFile), data);
  return data;
}

export async function recordTwinDomainAnalysis(runDir: string, source: Analysis, graph?: DomainGraph) {
  const kinds = new Map<string, number>();
  for (const node of graph?.nodes ?? []) kinds.set(node.kind, (kinds.get(node.kind) ?? 0) + 1);
  const data = twinAnalysisSchema.parse({ ...source, graph: {
    salvaged: graph !== undefined, nodes: graph?.nodes.length ?? 0, relationships: graph?.links.length ?? 0,
    kinds: [...kinds.keys()].sort().slice(0, 100).map(kind => ({ kind, count: kinds.get(kind) })),
  } });
  await writeJson(path.join(runDir, twinAnalysisFile), data);
  return data;
}

const checkId = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,99}$/;
export const repairChecks = (...groups: string[][]) =>
  [...new Set(groups.flat().filter(id => checkId.test(id)))].sort().slice(0, 40);
const measurements = z.array(z.object({ id: z.string(), passed: z.boolean() }));
export async function recordedFailedChecks(runDir: string, file: "parity.json" | "compiler.json" | "workflow.json") {
  try {
    const value: unknown = JSON.parse(await readFile(path.join(runDir, file), "utf8"));
    const parsed = file === "parity.json" ? z.object({ rounds: z.array(measurements) }).parse(value).rounds.at(-1) :
      file === "workflow.json" ? z.object({ results: z.object({ target: measurements.optional() }) }).parse(value).results.target :
        measurements.parse(value);
    return repairChecks(parsed?.filter(item => !item.passed).map(item => item.id) ?? []);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export class TwinCandidateDeployFailure extends Error {
  constructor(readonly check: string) { super("The candidate did not meet the deployment contract."); }
}

async function archiveEvidence(runDir: string, iteration: number) {
  const dir = path.join(runDir, "iterations", String(iteration));
  await mkdir(dir, { recursive: true });
  for (const name of iterationEvidence) {
    await copyFile(path.join(runDir, name), path.join(dir, name)).catch(ignoreMissing);
  }
  await copyFile(path.join(runDir, "receipts", "target-only.json"), path.join(dir, "target-only.json")).catch(ignoreMissing);
}
const iterationEvidence = ["compiler.json", "contract.json", "parity.json", "authorization.json", "workflow.json",
  "architecture-candidate.drawio", "architecture-candidate.svg", "architecture-candidate-presentation.svg",
  "architecture-candidate.html", "architecture-candidate.json",
  "generation-provenance.json", "staged-artifact.json", "look-and-feel.json"];
function ignoreMissing(error: NodeJS.ErrnoException) { if (error.code !== "ENOENT") throw error; }

/** A new turn is possible only after a measured candidate failure and a durable iteration receipt. */
export async function runTwinTaskIterations(options: {
  esb: Esb; runDir: string; maxIterations: number; analysis: Analysis; architecture: TwinTaskPlan["architecture"];
  outputs: string[]; sliced: boolean; generate(plan: TwinTaskPlan): Promise<string>;
  evaluate(commit: string, iteration: number): Promise<TwinIterationOutcome>;
  planning?(iteration: number): Promise<void>;
  tracker?: TwinStateTracker;
}) {
  const { esb, runDir, maxIterations, analysis, architecture, outputs, sliced, generate, evaluate } = options;
  let previous: Iteration | undefined;
  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    const previousChecks = previous?.checks ?? [];
    await options.tracker?.stage("generated-tasks", "running", iteration);
    const plan = await esb.step(`twin:generated-tasks-${iteration}`, async () => {
      await options.planning?.(iteration);
      const objectives = [
        `Preserve the behavior represented by ${architecture.components} source architecture components and ${architecture.relations} relationships relevant to this slice.`,
        ...(analysis.graph.salvaged ? [
          `Preserve the relevant semantics of the salvaged domain graph (${analysis.graph.nodes} nodes and ${analysis.graph.relationships} relationships).`,
        ] : []),
        ...(architecture.targetTables ? [
          `Honor the target runtime contract, including its ${architecture.targetTables} declared tables where applicable.`,
        ] : []),
        ...(previousChecks.length ? ["Correct the listed failed checks while preserving verified behavior."] : []),
      ];
      const value = twinTaskPlanSchema.parse({ iteration, previousCommit: previous?.commit, previousChecks, analysis, architecture,
        tasks: (sliced ? outputs.map(output => [output]) : [outputs]).map((roots, index) =>
          ({ id: `implementation-${index + 1}`, outputs: roots, objectives, checks: previousChecks })) });
      await writeJson(path.join(runDir, twinTaskPlanFile(iteration)), value);
      return value;
    });
    await options.tracker?.stage("generated-tasks", "passed", iteration);
    let candidate: string | undefined;
    let outcome: TwinIterationOutcome;
    try {
      candidate = await generate(plan);
      outcome = await evaluate(candidate, iteration);
    } catch (error) {
      await esb.step(`twin:iteration-interrupted-${iteration}`, () => writeJson(path.join(runDir, twinIterationFile(iteration)),
        twinIterationSchema.parse({ iteration, commit: candidate, result: "interrupted", checks: [], retrying: false })));
      throw error;
    }
    const failed = repairChecks(outcome.checks ?? []);
    const retrying = outcome.result === "failed" && failed.length > 0 && iteration < maxIterations;
    if (retrying) await options.tracker?.retry(iteration, candidate);
    previous = await esb.step(`twin:iteration-receipt-${iteration}`, async () => {
      await archiveEvidence(runDir, iteration);
      await copyFile(path.join(runDir, "architecture-model.json"), path.join(runDir, "iterations", String(iteration), "architecture-model.json")).catch(ignoreMissing);
      const value = twinIterationSchema.parse({ iteration, commit: candidate, result: outcome.result, checks: failed, retrying });
      await writeJson(path.join(runDir, twinIterationFile(iteration)), value);
      return value;
    });
    if (!previous.retrying) return { commit: candidate, outcome: { ...outcome, result: previous.result } };
    await esb.step(`twin:prepare-repair-${iteration + 1}`, async () => {
      const dir = path.join(runDir, "iterations", String(iteration));
      for (const name of ["compile-checkout", ...iterationEvidence])
        await rename(path.join(runDir, name), path.join(dir, name)).catch(ignoreMissing);
      const manifest = path.join(runDir, "architecture-model.json");
      const model = await readFile(manifest, "utf8").catch(error => { ignoreMissing(error); });
      if (model) {
        const { baseline } = z.object({ baseline: z.unknown().optional() }).parse(JSON.parse(model));
        await writeJson(manifest, { version: 1, baseline });
      }
      await rm(path.join(runDir, "receipts", "target-only.json"), { force: true });
    });
  }
  throw new Error("Twin task iteration limit is invalid.");
}
