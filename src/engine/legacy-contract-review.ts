// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";
import { devLocalReceipt } from "./dev-local-receipt.ts";
import { writeJson } from "./fsutil.ts";
import { assertLegacyContract, freezeTwinContract, legacyContract } from "./twin-contract-freeze.ts";
import type { Stage } from "./types.ts";

export async function reviewLegacyContract({ esb, run }: Pick<Stage, "esb" | "run">, runDir: string, runId: string, plan: {
  inventorySha256: string; entryPoints: { sourceCommit: string }; schema: unknown; decisions: LegacyDecisions; moduleCoverage?: unknown;
}, replayDigest?: string, nfrDigest?: string) {
  const contract = legacyContract.parse({ kind: "legacy-conversion", version: 1, source: plan.entryPoints.sourceCommit,
    inventoryDigest: plan.inventorySha256, entryPoints: plan.entryPoints, schema: plan.schema,
    fossMapping: plan.decisions.fossMapping, replayDigest, nfrDigest, fileTrackAssignments: plan.decisions.fileTrackAssignments,
    moduleCoverage: plan.moduleCoverage });
  const digest = await freezeTwinContract(esb, runDir, runId, contract, (state, extra) =>
    writeJson(path.join(runDir, "status.json"), { runId, state, ...extra, ...devLocalReceipt, at: new Date().toISOString() }), undefined, run);
  return Object.assign(async () => { await assertLegacyContract(runDir, runId, digest); }, { digest });
}
