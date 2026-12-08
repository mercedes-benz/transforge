// Implements operator decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { legacyDecisions } from "../project/legacy-decisions.ts";
import type { readNfrContract } from "./nfr-contract.ts";
import { writeJson } from "./fsutil.ts";
import { evaluateLegacyDecisions, inventoryDigest, recordInventoryCoverage, type recordLegacyPlan } from "./legacy-plan-stage.ts";
import { recordLegacyTraceability } from "./legacy-traceability.ts";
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
type Plan = Pick<Awaited<ReturnType<typeof recordLegacyPlan>>, "inventorySha256" | "entryPoints" | "schema" | "units" | "decisionReview">;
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
  contract?: Awaited<ReturnType<typeof readNfrContract>>, assumedInputs: readonly string[] = []) {
  let review = plan.decisionReview;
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
      const { expectedSeed, ...result } = await evaluateLegacyDecisions(inventory, plan.schema, locked.decisions, seedDirectory);
      result.metrics.missingInputs = result.metrics.missingInputs.filter(input => !assumedInputs.includes(input));
      const complete = !result.metrics.missingInputs.length && Object.values(result.metrics.gates).every(gate => gate === "passed");
      const traceability = complete ?
        await recordLegacyTraceability(runDir, plan.entryPoints.sourceCommit, inventory, locked.decisions.exclusions, true) : undefined;
      await recordInventoryCoverage(runDir, inventory, plan.units.length, result.metrics, true);
      await writeJson(path.join(runDir, "receipts", `operator-decisions-${round}.json`), {
        ...locked, ...result, complete, ...(fromContract && { nfrSha256: contract.sha256 }),
      });
      return { ...result, expectedSeed, traceability };
    });
    if (checked.traceability) return { ...plan, gates: checked.metrics.gates, missingInputs: checked.metrics.missingInputs,
      expectedSeed: checked.expectedSeed, traceability: checked.traceability, decisions: locked.decisions, assumedCount: checked.metrics.assumedCount };
    review = { metrics: checked.metrics, exclusionCandidates: checked.exclusionCandidates, decisions: locked.decisions };
  }
}
