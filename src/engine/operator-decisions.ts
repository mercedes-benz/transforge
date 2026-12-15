// Implements operator decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { reconciledSchemaFile } from "../checks/legacy-schema-baseline.ts";
import { checkFossMapping } from "../project/foss-mapping.ts";
import { legacyDecisions } from "../project/legacy-decisions.ts";
import type { readNfrContract } from "./nfr-contract.ts";
import { writeJson } from "./fsutil.ts";
import { evaluateLegacyDecisions, inventoryDigest, recordInventoryCoverage, type recordLegacyPlan } from "./legacy-plan-stage.ts";
import { recordLegacyTraceability } from "./legacy-traceability.ts";
import { reviewedFileUnits } from "./legacy-file-tracks.ts";
import { projectLegacyModule } from "./legacy-module-scope.ts";
import { legacyReplayDraft } from "./legacy-replay-draft.ts";
import { contractBackend } from "./legacy-entry-points.ts";
import type { Stage } from "./types.ts";

/** Defines operator Decisions Waiting. */
export const operatorDecisionsWaiting = "waiting_operator_decisions";
/** Defines operator Decisions Topic. */
export const operatorDecisionsTopic = (round: number) => `operator-decisions:${round}`;
/** Defines operator Decisions Submission. */
export const operatorDecisionsSubmission = z.strictObject({
  stateVersion: z.string().regex(/^[a-f0-9]{64}$/),
  decisions: legacyDecisions,
});
const submitted = operatorDecisionsSubmission.extend({ runId: z.string(), round: z.number().int().nonnegative(),
  by: z.string().min(1).max(255) });
type RecordedPlan = Awaited<ReturnType<typeof recordLegacyPlan>>;
type Review = Omit<RecordedPlan["decisionReview"], "scopeInventory"> & Partial<Pick<RecordedPlan["decisionReview"], "scopeInventory">>;
type Plan = Pick<RecordedPlan, "inventorySha256" | "entryPoints" | "schema" | "units"> &
  Partial<Pick<RecordedPlan, "tracks" | "nodes" | "replay" | "readOnlyPaths">> & { decisionReview: Review };
type ModuleCoverage = NonNullable<ReturnType<typeof projectLegacyModule>>["receipt"] & { reviewedBy: string };
const roundFile = (round: number) => `inventory/operator-decisions-${round}.json`;
/** Read Operator Decisions Review. */
export async function readOperatorDecisionsReview(runDir: string, round: number) {
  try {
    return JSON.parse(await readFile(path.join(runDir, roundFile(round)), "utf8")) as Plan["decisionReview"];
  } catch { return; }
}

/** Wait For Operator Decisions. */
export async function waitForOperatorDecisions<P extends Plan>(stage: Pick<Stage, "esb" | "run">, runId: string, runDir: string, plan: P,
  status: (state: string, extra: object, checkpoint: string) => Promise<string>, seedDirectory?: string,
  contract?: Awaited<ReturnType<typeof readNfrContract>>, assumedInputs: readonly string[] = [], allowModuleScope = false) {
  let review = { ...plan.decisionReview,
    scopeInventory: allowModuleScope ? plan.decisionReview.scopeInventory : undefined };
  for (let round = 0; ; round++) {
    const fromContract = round === 0 && contract?.decisions;
    if (!fromContract) {
      await stage.run(`operator-decisions:review:${round}`, () => writeJson(path.join(runDir, roundFile(round)), review));
      await status(operatorDecisionsWaiting, { decisionRound: round }, `${operatorDecisionsWaiting}:${round}`);
    }
    const received = submitted.safeParse(fromContract ? {
      decisions: fromContract, stateVersion: contract.stateVersion, runId, by: contract.by, round,
    } : await stage.esb.receive(operatorDecisionsTopic(round), 604800));
    if (!received.success || received.data.runId !== runId || received.data.round !== round)
      throw new Error("Verified operator decisions are required.");
    const locked = received.data;
    const checked = await stage.run(`operator-decisions:evaluate:${round}`, async () => {
      const inventory = JSON.parse(await readFile(path.join(runDir, "inventory", "business_inventory.json"), "utf8")) as LegacyInventory;
      if (inventoryDigest(inventory) !== plan.inventorySha256) throw new Error("The frozen legacy inventory changed.");
      const { baseline, fileTracks, ...result } = await evaluateLegacyDecisions(inventory, plan.schema, locked.decisions, seedDirectory, plan.tracks);
      result.metrics.missingInputs = result.metrics.missingInputs.filter(input => !assumedInputs.includes(input));
      const mapping = checkFossMapping(locked.decisions.fossMapping, inventory.libraries, locked.decisions.libraries);
      if (!mapping) result.metrics.missingInputs.push("foss-mapping.json");
      const files = reviewedFileUnits(locked.decisions.fileTrackAssignments ?? []);
      const scope = locked.decisions.moduleScope;
      const eligible = !result.metrics.missingInputs.length &&
        Object.values(result.metrics.gates).every(gate => gate === "passed");
      const projected = scope && eligible && review.scopeInventory ?
        projectLegacyModule(scope, plan, inventory, baseline?.schema ?? plan.schema, baseline?.expectedSeed,
          files, new Set(locked.decisions.exclusions.map(item => item.path)), assumedInputs.includes("database-access")) : undefined;
      if (scope && eligible && (!projected || !plan.replay)) result.metrics.missingInputs.push("reviewed-module-scope");
      const complete = eligible && !result.metrics.missingInputs.length;
      const reconciled = baseline?.schema && "baseline" in baseline.schema ? baseline.schema : undefined;
      const traceability = complete ?
        await recordLegacyTraceability(runDir, plan.entryPoints.sourceCommit, projected?.inventory ?? inventory, locked.decisions.exclusions, true, inventory) : undefined;
      const fullReplay = plan.replay;
      const scoped = complete && projected && fullReplay ? await (async () => {
        const { inventory: scopedInventory, receipt, ...effective } = projected;
        const excluded = new Set(locked.decisions.exclusions.map(item => item.path));
        const bladeFiles = inventory.files.filter(file => !excluded.has(file.path));
        const replay = await legacyReplayDraft(path.join(runDir, "source"), scopedInventory, effective.entryPoints, plan.readOnlyPaths ?? [], bladeFiles);
        const moduleCoverage: ModuleCoverage = { ...receipt, reviewedBy: locked.by };
        await writeJson(path.join(runDir, "inventory", "replay-manifest-full-draft.json"), fullReplay);
        await writeJson(path.join(runDir, "inventory", "replay-manifest-draft.json"), replay);
        await writeJson(path.join(runDir, "inventory", "module-scope.json"), moduleCoverage);
        return { ...effective, replay, moduleCoverage };
      })() : undefined;
      if (complete && mapping) {
        if (reconciled) await writeJson(path.join(runDir, reconciledSchemaFile), reconciled);
        await writeJson(path.join(runDir, "inventory", "foss-mapping.json"), mapping);
        await writeJson(path.join(runDir, "inventory", "business-pack.json"), {
          version: 1, inventorySha256: plan.inventorySha256, reviewedBy: locked.by, fossMapping: mapping,
          ...(scoped && { moduleCoverage: scoped.moduleCoverage }),
          ...(locked.decisions.fileTrackAssignments && { fileTrackAssignments: locked.decisions.fileTrackAssignments }),
        });
      }
      await recordInventoryCoverage(runDir, inventory, scoped?.units.length ?? (plan.units.length + (complete ? files.length : 0)),
        result.metrics, true, contractBackend(plan.entryPoints));
      await writeJson(path.join(runDir, "receipts", `operator-decisions-${round}.json`), {
        ...locked, ...result, complete, ...(scoped && { moduleCoverage: scoped.moduleCoverage }),
        ...(reconciled && { reconciledSchemaSha256: reconciled.sha256 }),
        ...(fromContract && { nfrSha256: contract.sha256 }),
      });
      return { ...result, fileTracks, expectedSeed: baseline?.expectedSeed, reconciled, traceability, scoped, fossMappingRecorded: complete && !!mapping };
    });
    if (checked.traceability) {
      if (!checked.fossMappingRecorded) throw new Error("A validated FOSS mapping is required before conversion.");
      const files = reviewedFileUnits(locked.decisions.fileTrackAssignments ?? []);
      return { ...plan, units: [...plan.units, ...files.map(file => file.unit)], nodes: [...plan.nodes ?? [], ...files.map(file => file.node)],
        gates: checked.metrics.gates, missingInputs: checked.metrics.missingInputs,
        schema: checked.reconciled ?? plan.schema, expectedSeed: checked.expectedSeed, traceability: checked.traceability,
        ...checked.scoped, replay: (checked.scoped?.replay ?? plan.replay) as P["replay"],
        decisions: locked.decisions, assumedCount: checked.metrics.assumedCount };
    }
    review = { ...review, metrics: checked.metrics, exclusionCandidates: checked.exclusionCandidates,
      ...(checked.fileTracks && { fileTracks: checked.fileTracks }), decisions: locked.decisions };
  }
}
