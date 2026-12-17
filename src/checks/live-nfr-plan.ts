// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { screenPath } from "../project/parity-schema.ts";
import { verifiedRuntimeReceipt, type CandidateBinding } from "./legacy-evidence.ts";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const selector = z.string().trim().min(1).max(200);
const unique = (names: string[]) => new Set(names).size === names.length;
const roleMatrix = z.strictObject({
  identityPath: screenPath,
  roles: z.array(z.strictObject({ id, tokenEnv: z.string().regex(/^TF4_NFR_ROLE_[A-Z0-9_]{1,64}$/) })).min(2).max(20),
  screens: z.array(z.strictObject({ id, path: screenPath, selector, reads: z.array(screenPath).max(30).default([]) })).min(1).max(30),
  cells: z.array(z.strictObject({ role: id, screen: id, allowed: z.boolean() })).min(2).max(100),
}).refine(({ roles, screens, cells }) => unique(roles.map(role => role.id)) && unique(roles.map(role => role.tokenEnv)) &&
  unique(screens.map(screen => screen.id)) && unique(cells.map(cell => `${cell.role}/${cell.screen}`)) &&
  cells.every(cell => roles.some(role => role.id === cell.role) && screens.some(screen => screen.id === cell.screen)) &&
  screens.every(screen => cells.some(cell => cell.screen === screen.id && cell.allowed) &&
    cells.some(cell => cell.screen === screen.id && !cell.allowed)), "Expected unique, declared allow and deny cells on every screen.");
const shiftJis = z.strictObject({ encodePath: screenPath, decodePath: screenPath })
  .refine(({ encodePath, decodePath }) => encodePath !== decodePath, "Expected distinct encode and decode endpoints.");

/** Defines the project-owned, non-secret candidate probe plan. */
export const liveNfrPlan = z.strictObject({ roleMatrix: roleMatrix.optional(), shiftJis: shiftJis.optional() })
  .refine(plan => Boolean(plan.roleMatrix || plan.shiftJis), "Expected at least one live NFR probe.");
/** Describes the live NFR probe plan. */
export type LiveNfrPlan = z.infer<typeof liveNfrPlan>;

/** Selects only probes requested by the locked rules. */
export function selectLiveNfrPlan(plan: LiveNfrPlan | undefined, verifiers: (string | undefined)[]) {
  const roleMatrix = verifiers.includes("role-matrix") ? plan?.roleMatrix : undefined;
  const shiftJis = verifiers.includes("shift-jis-adapter") ? plan?.shiftJis : undefined;
  return roleMatrix || shiftJis ? { roleMatrix, shiftJis } : undefined;
}

const observations = z.strictObject({ "role-matrix": z.boolean().optional(), "shift-jis-adapter": z.boolean().optional() });
const proof = z.strictObject({ receipt: z.unknown(), planSha256: z.string().regex(/^[a-f0-9]{64}$/), observations });
type Observations = z.infer<typeof observations>;
const planDigest = (plan: LiveNfrPlan) => createHash("sha256").update(JSON.stringify(plan)).digest("hex");
const names = { "role-matrix": "Authenticated candidate allow and deny screen matrix",
  "shift-jis-adapter": "Candidate Shift-JIS encode and decode byte vectors" } as const;
const tests = (measured: Observations) => (Object.keys(names) as (keyof Observations)[])
  .filter(key => measured[key] !== undefined).map(key => names[key]);

/** Records observations made by the independent verifier against the running candidate. */
export function liveNfrProof(candidate: CandidateBinding, plan: LiveNfrPlan, measured: Observations) {
  return { receipt: { ...candidate, gate: "nfr", observedImageDigest: candidate.imageDigest, tests: tests(measured) },
    planSha256: planDigest(plan), observations: measured };
}

/** Verifies the candidate identity, exact probe plan and covered checks before accepting results. */
export function verifiedNfrFunctional(candidate: CandidateBinding, plan: LiveNfrPlan, input: unknown): Observations {
  const parsed = proof.safeParse(input);
  if (!parsed.success || parsed.data.planSha256 !== planDigest(plan)) return {};
  const { receipt, observations: measured } = parsed.data;
  const verified = verifiedRuntimeReceipt(candidate, "nfr", receipt);
  if (!verified || JSON.stringify(verified.tests) !== JSON.stringify(tests(measured)) ||
      Boolean(plan.roleMatrix) !== (measured["role-matrix"] !== undefined) ||
      Boolean(plan.shiftJis) !== (measured["shift-jis-adapter"] !== undefined)) return {};
  return measured;
}
