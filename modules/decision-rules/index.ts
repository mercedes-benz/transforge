// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { ZenEngine } from "@gorules/zen-engine";
import { z } from "zod";

const output = z.object({ next: z.enum(["passed", "stagnated", "exhausted", "retry"]) });
const promotionOutput = z.object({ allow: z.boolean() });
const engine = new ZenEngine();
const models = new Map<string, Promise<ReturnType<ZenEngine["createDecision"]>>>();

async function evaluate(model: "iteration" | "twin-promotion" | "legacy-publication" | "nfr-requirement", input: object) {
  let decision = models.get(model);
  if (!decision) {
    decision = readFile(new URL(`../../playbooks/decisions/${model}.json`, import.meta.url)).then(source => engine.createDecision(source));
    models.set(model, decision);
  }
  return (await (await decision).evaluate(input)).result;
}

/** Returns iteration Decision. */
export async function iterationDecision(input: {
  passed: boolean; iteration: number; maxIterations: number; repeatedRounds: number; stagnationWindow: number;
}) {
  return output.parse(await evaluate("iteration", input)).next;
}

/** Returns twin Promotion Decision. */
export async function twinPromotionDecision(input: { fhir: boolean; roles: boolean; database: boolean; browser: boolean }) {
  return promotionOutput.parse(await evaluate("twin-promotion", input)).allow;
}

/** Returns nfr Requirement Decision. */
export async function nfrRequirementDecision(input: { evidence: boolean; bans: boolean; twin: boolean }) {
  return promotionOutput.parse(await evaluate("nfr-requirement", input)).allow;
}

/** Defines legacy Gate Names. */
export const legacyGateNames = [
  "file-assignment", "library-disposition", "architecture", "java-call-graph", "typescript-api-wiring",
  "error-table-write-traceability", "validation-rule-diff", "rendered-from-data", "runtime-evidence-integrity", "deployment",
] as const;
/** Describes legacy Gate Metrics. */
export type LegacyGateMetrics = Partial<Record<typeof legacyGateNames[number] | "csharp-call-graph", "passed" | "failed">>;

/** Returns the gates a conversion must pass for the generated backend. */
export const requiredGateNames = (backend: "spring-boot" | "aspnet-core" = "spring-boot") =>
  legacyGateNames.map(gate => backend === "aspnet-core" && gate === "java-call-graph" ? "csharp-call-graph" as const : gate);

/** Returns legacy Publication Decision. */
export async function legacyPublicationDecision(planned: number, contextReady: number, gates: LegacyGateMetrics, inputGaps = 0, assumedCount = 0,
  scope: "full" | "source-only" = "full", backend: "spring-boot" | "aspnet-core" = "spring-boot") {
  const required = requiredGateNames(backend).filter(gate => scope === "full" || (gate !== "runtime-evidence-integrity" && gate !== "deployment"));
  const missing = required.filter(gate => gates[gate] !== "passed" && gates[gate] !== "failed");
  const failed = required.filter(gate => gates[gate] === "failed");
  const { allow } = promotionOutput.parse(await evaluate("legacy-publication", {
    planned, contextReady, missing: missing.length, failed: failed.length, inputGaps, assumedCount,
  }));
  return scope === "full" ? { allow, missing, failed } : {
    allow: false, allowParityPending: allow, missing, failed, deferred: ["runtime-evidence-integrity", "deployment"], scope,
  };
}

/** Returns repeated Failures. */
export function repeatedFailures(failures: string[], previous: { signature: string; rounds: number } | undefined) {
  const signature = JSON.stringify([...failures].sort());
  return { signature, rounds: previous?.signature === signature ? previous.rounds + 1 : 1 };
}
