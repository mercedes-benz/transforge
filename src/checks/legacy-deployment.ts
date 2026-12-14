// Implements legacy deployment.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { deploymentFailure, sanitizeDeploymentReason, type StageFailure } from "./deployment-failure.ts";
import { verifiedRuntimeReceipt, type CandidateBinding, type RuntimeReceipt } from "./legacy-evidence.ts";
import type { SeedSummary } from "./legacy-seed-export.ts";
import { verifiedNfrFunctional, type LiveNfrPlan } from "./live-nfr-plan.ts";
import { observedSchema, torqueSchemaMatches, type legacyTorqueSchema } from "./legacy-torque-schema.ts";
import { VerifierImageSignatureError, type SignatureFailure } from "./verify-registry.ts";

const signatureMessages: Record<SignatureFailure, string> = {
  "registry-unauthorized": "Deployment verification is blocked: the worker's verifier registry credential cannot read the image or its signature. Grant read-only access to that exact repository on the verifier pull token; do not skip signature verification.",
  "signature-missing": "Deployment verification is blocked: the exact image digest has no TF4 signature. Scan, sign, and independently verify the exact image digest through the approved signing process, then retry from the failed step.",
  "signature-mismatch": "Deployment verification is blocked: the image signature did not verify against the trusted TF4 key. Do not run the image; re-qualify the exact image digest through the approved signing process.",
  unavailable: "Deployment verification is blocked: the verifier image signature could not be verified. Check registry read access and scan, sign, and independently verify the exact image digest through the approved signing process.",
};

const incomplete = "The deployment verifier did not establish manifest validity, probes, health, a datasource, applied Flyway, and production-schema isolation";
const name = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const tableName = z.string().regex(/^[A-Za-z_][\w.]{0,127}$/);
const row = z.strictObject({ table: tableName, rows: z.number().int().nonnegative(), checksum: sha });
const checks = z.strictObject({
  receipt: z.unknown(),
  schemaValidated: z.literal(true),
  dryRunAccepted: z.literal(true),
  workload: name,
  secretRefs: z.array(name).min(1),
  image: z.string().regex(/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/),
  probes: z.strictObject({ readiness: z.literal(true), liveness: z.literal(true) }),
  healthy: z.literal(true),
  datasourceCount: z.literal(1),
  flyway: z.strictObject({ present: z.literal(true), applied: z.literal(true), history: z.array(z.strictObject({
    version: z.string().max(100), checksum: z.number().int(), success: z.literal(true),
  })).min(1).max(1000) }),
  fixtureSchemaReferences: z.array(z.string()).length(0),
  candidateSeed: z.array(row).min(1).max(10_000),
  observedSchema,
  nfr: z.unknown().optional(),
});
/** Describes deploy Verifier. */
export type DeployVerifier = (candidate: CandidateBinding, plan?: LiveNfrPlan) => Promise<z.input<typeof checks>>;

type DeploymentVerdict = { passed: boolean; patchable: boolean; failures: string[]; receipt?: RuntimeReceipt;
  blocked?: { check: "image-signature"; image: string; reason: SignatureFailure; message: string };
  stageFailure?: StageFailure; nfrFunctional?: ReturnType<typeof verifiedNfrFunctional> };

/** Verify Legacy Deployment. */
export async function verifyLegacyDeployment(candidate: CandidateBinding | undefined,
  structure: Awaited<ReturnType<typeof legacyTorqueSchema>>, expectedSeed: readonly SeedSummary[] | undefined, verify?: DeployVerifier,
  plan?: LiveNfrPlan): Promise<DeploymentVerdict> {
  if (!candidate || !verify) return { passed: false, patchable: false, failures: ["Independent image build and deployment verification are unavailable."] };
  if (!expectedSeed?.length)
    return { passed: false, patchable: false, failures: ["A complete sanitized legacy seed export is required."] };
  if (structure.unresolved.length || !structure.tables.length)
    return { passed: false, patchable: false, failures: ["A complete legacy schema structure contract is required."] };
  let failure: ReturnType<typeof deploymentFailure> | undefined;
  const result = await verify(candidate, plan).catch((error: unknown) => {
    if (error instanceof VerifierImageSignatureError) return error;
    failure = deploymentFailure(error);
  });
  if (failure) return { passed: false, patchable: failure.patchable, failures: [`${incomplete}: ${failure.stage?.stage ?? "unavailable"}: ${failure.reason}`],
    ...(failure.stage && { stageFailure: failure.stage }) };
  if (result instanceof VerifierImageSignatureError) {
    const message = signatureMessages[result.reason];
    return { passed: false, patchable: false, failures: [message],
      blocked: { check: "image-signature", image: result.image, reason: result.reason, message } };
  }
  const parsed = checks.safeParse(result);
  if (!parsed.success) return { passed: false, patchable: true,
    failures: [`${incomplete}: schema: ${sanitizeDeploymentReason(parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "))}`] };
  const item = parsed.data;
  const receipt = verifiedRuntimeReceipt(candidate, "deployment", item.receipt);
  const failures: string[] = [];
  if (!torqueSchemaMatches(structure, item.observedSchema))
    failures.push("Flyway schema does not match the complete legacy structure contract.");
  if (!receipt || !item.image.endsWith(`@${candidate.imageDigest}`) || /:latest@/.test(item.image))
    failures.push("Deployment image does not match the immutable candidate image.");
  const expected = new Set(structure.tables.map(table => table.name));
  const baseline = new Map(expectedSeed.map(row => [row.table, row]));
  const actual = new Map(item.candidateSeed.map(row => [row.table.toUpperCase(), row]));
  if (!expected.size || baseline.size !== expected.size || actual.size !== expected.size ||
      baseline.size !== expectedSeed.length || actual.size !== item.candidateSeed.length)
    failures.push("Seed verification did not cover every planned table exactly once.");
  for (const table of expected) {
    const legacy = baseline.get(table), target = actual.get(table);
    if (!legacy || !target || legacy.rows !== target.rows || legacy.checksum !== target.checksum)
      failures.push(`Seed row count or checksum differs for ${table}.`);
  }
  const nfrFunctional = !failures.length && plan ? verifiedNfrFunctional(candidate, plan, item.nfr) : undefined;
  return { passed: failures.length === 0, patchable: failures.length > 0, failures, receipt, ...(nfrFunctional && { nfrFunctional }) };
}
