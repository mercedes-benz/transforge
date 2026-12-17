// Implements rewind proof.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { jsonDigest } from "../engine/nfr-contract-revision.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const version = z.string().min(1).max(128);
/** Defines rewind Proof File. */
export const rewindProofFile = "receipts/enterprise-rewind-proof.json";
const binding = z.strictObject({
  runId: z.string().min(1).max(101), fromVersion: version, toVersion: version,
  checkpoint: z.number().int().nonnegative(), checkpointName: z.string().regex(/^enterprise:wave:\d+:verify:\d+$/),
  candidate: z.string().regex(/^[a-f0-9]{40}$/), planSha256: digest, ledgerSha256: digest, journalSha256: digest,
});
const proof = binding.extend({ sha256: digest });
/** Describes rewind Binding. */
export type RewindBinding = z.infer<typeof binding>;

/** Returns rewind Journal Digest. */
export function rewindJournalDigest(steps: readonly { name: string; functionID: number; output: unknown; error: unknown }[], cut: number) {
  return jsonDigest(steps.filter(step => step.functionID < cut).map(({ name, functionID, output, error }) =>
    [name, functionID, output, error]));
}

/** Returns rewind Proof. */
export function rewindProof(input: RewindBinding) {
  const parsed = binding.parse(input);
  return { ...parsed, sha256: jsonDigest(parsed) };
}

/** Returns proved Enterprise Rewind. */
export async function provedEnterpriseRewind(root: string, expected: RewindBinding) {
  const file = path.join(root, rewindProofFile);
  try {
    if (await realpath(file) !== file) return false;
    const parsed = proof.parse(JSON.parse(await readFile(file, "utf8")));
    const { sha256, ...actual } = parsed;
    return expected.runId === path.basename(root) && sha256 === jsonDigest(actual) && sha256 === rewindProof(expected).sha256;
  } catch {
    return false;
  }
}
