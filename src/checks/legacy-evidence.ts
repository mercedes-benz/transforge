// Implements legacy evidence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const binding = z.strictObject({
  runId: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/),
  candidateSha: z.string().regex(/^[a-f0-9]{40}$/),
  imageDigest: digest,
});
/** Describes candidate Binding. */
export type CandidateBinding = z.infer<typeof binding>;

const gate = z.enum(["traceability", "business-parity", "ui-parity", "nfr", "deployment"]);
/** Describes runtime Gate. */
export type RuntimeGate = z.infer<typeof gate>;
const receipt = binding.extend({
  gate,
  observedImageDigest: digest,
  tests: z.array(z.string().trim().min(1).max(200)).min(1).max(10_000),
});
/** Describes runtime Receipt. */
export type RuntimeReceipt = z.input<typeof receipt>;

/** Returns verified Runtime Receipt. */
export function verifiedRuntimeReceipt(expected: CandidateBinding, verifier: RuntimeGate, input: unknown) {
  const identity = binding.safeParse(expected);
  const result = receipt.safeParse(input);
  if (!identity.success || !result.success) return;
  const parsed = result.data;
  if (parsed.runId !== expected.runId || parsed.candidateSha !== expected.candidateSha ||
      parsed.imageDigest !== expected.imageDigest || parsed.observedImageDigest !== expected.imageDigest ||
      parsed.gate !== verifier) return;
  const seen = new Set<string>();
  for (const name of parsed.tests) {
    const normalized = name.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
    if (seen.has(normalized) || /(?:\{[^}]*\}|<[^>]*>|\btodo\b|\bplaceholder\b|(?:^|\s)#\s*\d+\s*$)/u.test(normalized) ||
        /^(?:[a-z0-9]+[ _-]+){0,3}(?:test|check|scenario|case)[ _-]*\d+$/u.test(normalized)) return;
    seen.add(normalized);
  }
  return parsed;
}
