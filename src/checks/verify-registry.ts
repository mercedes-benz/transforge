// Publishes verifier candidates to a scoped Azure registry.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const revision = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const host = z.string().regex(/^[a-z0-9]{5,50}\.azurecr\.io$/);
const context = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/).refine(name => name !== "kind-tf4-verify");
const absolutePath = z.string().max(4096).refine(path.isAbsolute);
type Command = (file: string, args: string[]) => Promise<string>;
const command: Command = async (file, args) => (await run(file, args, { timeout: 120_000, maxBuffer: 1_000_000 })).stdout;

/** Reads the opt-in AKS target; partial configuration fails closed. */
export function aksVerifier(env: NodeJS.ProcessEnv = process.env) {
  if (env.TF4_VERIFY_AKS_CONTEXT === undefined && env.TF4_VERIFY_ACR_HOST === undefined) return;
  return {
    context: context.parse(env.TF4_VERIFY_AKS_CONTEXT),
    kubeconfig: absolutePath.parse(env.TF4_VERIFY_KUBECONFIG),
    host: host.parse(env.TF4_VERIFY_ACR_HOST),
  };
}

/** Returns the candidate repository shared between publication and verification. */
export function candidateRepository(candidateSha: string, registry?: string) {
  const sha = revision.parse(candidateSha);
  return registry === undefined ? `docker.io/tf4/verified-candidate-${sha}` : `${host.parse(registry)}/transforge4/verified-candidate`;
}

/** Imports an OCI archive and verifies the digest returned by ACR. */
export async function publishVerifierImage(registry: string, candidateSha: string, expectedDigest: string, archive: Buffer,
  execute: Command = command) {
  const repository = candidateRepository(candidateSha, registry);
  const expected = digest.parse(expectedDigest);
  const staging = `${repository}:${candidateSha}-${randomUUID()}`;
  const dir = await mkdtemp(path.join(tmpdir(), "tf4-verifier-"));
  try {
    const file = path.join(dir, "candidate.tar");
    await writeFile(file, archive, { mode: 0o600 });
    let observed: string;
    try {
      await execute("regctl", ["image", "import", staging, file]);
      observed = (await execute("regctl", ["image", "digest", staging])).trim();
    } catch {
      throw new Error("The candidate image could not be published and resolved in the verification registry.");
    }
    if (observed !== expected) throw new Error("The verification registry returned a different candidate digest.");
    return `${repository}@${expected}`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type SignatureFailure = "registry-unauthorized" | "signature-missing" | "signature-mismatch" | "unavailable";

/** Reports a verifier image whose signature could not be established. */
export class VerifierImageSignatureError extends Error {
  constructor(readonly image: string, readonly reason: SignatureFailure = "unavailable") {
    super("The AKS verifier image did not have a verified TF4 signature.");
  }
}

/** Classifies cosign output into a safe reason without retaining the raw text. */
export function classifySignatureFailure(output: string): SignatureFailure {
  if (/\b(UNAUTHORIZED|DENIED)\b|authentication required/.test(output)) return "registry-unauthorized";
  if (/no signatures found/i.test(output)) return "signature-missing";
  if (/no matching signatures|invalid signature|signature mismatch/i.test(output)) return "signature-mismatch";
  return "unavailable";
}

/** Requires a trusted signature before running an AKS verifier image. */
export async function verifyRegistrySignature(registry: string, image: string,
  key = process.env.TF4_VERIFY_COSIGN_PUBLIC_KEY, execute: Command = command) {
  const prefix = `${host.parse(registry)}/transforge4/`;
  if (!image.startsWith(prefix) || !/^[a-z0-9-]+@sha256:[a-f0-9]{64}$/.test(image.slice(prefix.length)) ||
      !key || !absolutePath.safeParse(key).success) throw new Error("Expected a TF4 ACR image digest and trusted Cosign public key.");
  try {
    await execute("cosign", ["verify", "--key", key, "--insecure-ignore-tlog=true", image]);
  } catch (error) {
    const { stderr, message } = error as { stderr?: unknown; message?: unknown };
    const output = [stderr, message].filter((part): part is string => typeof part === "string").join("\n");
    throw new VerifierImageSignatureError(image, classifySignatureFailure(output));
  }
}
