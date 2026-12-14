// Implements signed runtime evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { parityFailure, type ParityFailure } from "./parity-failure.ts";
import { verifiedRuntimeReceipt, type CandidateBinding, type RuntimeReceipt } from "./legacy-evidence.ts";

const verifierSchema = z.enum(["stagehand-screen", "api-parity", "postgres-db-diff"]);
/** Describes live Verifier. */
export type LiveVerifier = z.infer<typeof verifierSchema>;
const gates = { "stagehand-screen": "ui-parity", "api-parity": "business-parity", "postgres-db-diff": "business-parity" } as const;
const signed = z.strictObject({ verifier: verifierSchema, receipt: z.unknown(),
  evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/), signature: z.string().regex(/^[\w-]{86}$/) });
/** Describes signed Runtime Evidence. */
export type SignedRuntimeEvidence = Omit<z.infer<typeof signed>, "receipt"> & { receipt: RuntimeReceipt };
/** Describes live Verifier Keys. */
export type LiveVerifierKeys = Readonly<Record<LiveVerifier, KeyObject>>;
/** Describes runtime Evidence Signer. */
export type RuntimeEvidenceSigner = (verifier: LiveVerifier, identity: CandidateBinding, observedImageDigest: string,
  tests: string[], evidenceSha256: string) => Promise<SignedRuntimeEvidence>;
/** Defines live Verifiers. */
export const liveVerifiers = verifierSchema.options;
const bytes = (verifier: LiveVerifier, receipt: RuntimeReceipt, digest: string) =>
  Buffer.from(JSON.stringify(["tf4-live-evidence-v1", verifier, receipt, digest]));

function signingInput(verifier: LiveVerifier, identity: CandidateBinding, observedImageDigest: string,
  tests: string[], evidenceSha256: string) {
  const receipt = verifiedRuntimeReceipt(identity, gates[verifier], { ...identity, gate: gates[verifier], observedImageDigest, tests });
  if (!receipt || !/^[a-f0-9]{64}$/.test(evidenceSha256)) throw new Error("Invalid evidence or signer.");
  return { receipt, payload: bytes(verifier, receipt, evidenceSha256) };
}

/** Returns sign Runtime Evidence. */
export function signRuntimeEvidence(verifier: LiveVerifier, identity: CandidateBinding, observedImageDigest: string,
  tests: string[], evidenceSha256: string, key: KeyObject): SignedRuntimeEvidence {
  const { receipt, payload } = signingInput(verifier, identity, observedImageDigest, tests, evidenceSha256);
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw new Error("Invalid evidence or signer.");
  const signature = sign(null, payload, key).toString("base64url");
  return { verifier, receipt, evidenceSha256, signature };
}

/** Returns receipt Signer. */
export function receiptSigner(keys: LiveVerifierKeys, signInJob: (verifier: LiveVerifier, payload: Buffer) => Promise<string>): RuntimeEvidenceSigner {
  return async (verifier, identity, observedImageDigest, tests, evidenceSha256) => {
    const { receipt, payload } = signingInput(verifier, identity, observedImageDigest, tests, evidenceSha256);
    const signature = await signInJob(verifier, payload);
    const key = keys[verifier];
    if (key.type !== "public" || key.asymmetricKeyType !== "ed25519" || !/^[\w-]{86}$/.test(signature) ||
        !verify(null, payload, key, Buffer.from(signature, "base64url"))) throw new Error("Invalid verifier signature.");
    return { verifier, receipt, evidenceSha256, signature };
  };
}
/** Verify Signed Runtime Evidence. */
export function verifySignedRuntimeEvidence(identity: CandidateBinding, input: unknown, keys: LiveVerifierKeys, allowPartial = false) {
  const parsed = z.array(signed).min(allowPartial ? 1 : verifierSchema.options.length).max(verifierSchema.options.length).safeParse(input);
  if (!parsed.success) return [];
  const results = [];
  const seen = new Set<LiveVerifier>();
  for (const { verifier, receipt, evidenceSha256, signature } of parsed.data) {
    const trusted = keys[verifier];
    const validated = verifiedRuntimeReceipt(identity, gates[verifier], receipt);
    if (!validated || seen.has(verifier) || trusted?.type !== "public" || trusted.asymmetricKeyType !== "ed25519" ||
        !verify(null, bytes(verifier, validated, evidenceSha256), trusted, Buffer.from(signature, "base64url"))) return [];
    seen.add(verifier);
    results.push({ verifier, receipt: validated, evidenceSha256, signature });
  }
  return results;
}

/** Verify Runtime Parity. */
export async function verifyRuntimeParity(candidate?: CandidateBinding,
  collect?: (identity: CandidateBinding) => Promise<SignedRuntimeEvidence[]>, keys?: LiveVerifierKeys) {
  let failure: ParityFailure | undefined;
  const collected = candidate && collect && keys ? await collect(candidate).catch(error => { failure = parityFailure(error); }) : undefined;
  const observations = candidate && keys ? verifySignedRuntimeEvidence(candidate, collected, keys) : [];
  return { passed: observations.length === verifierSchema.options.length, observations, ...(failure && { failure }) };
}

/** Returns a failed runtime verdict that keeps the sanitized reason. */
export const runtimeFailure = (error: unknown) => ({ passed: false, observations: [] as SignedRuntimeEvidence[], failure: parityFailure(error) });
