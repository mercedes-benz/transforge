// Implements nfr contract revision.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash, randomUUID } from "node:crypto";
import { link, readFile, realpath, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { NfrDefinition } from "../playbook/nfr-schema.ts";
import type { Playbook } from "../playbook/schema.ts";
import { changedPaths, git } from "./fsutil.ts";
import { nfrChoiceModesMatch, resolveNfrChoices, type nfrDelegation, type readNfrContract } from "./nfr-contract.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const name = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const ledgerEntry = z.object({ id: hash, status: z.literal("generated"), commit });
/** Defines nfr Revision File. */
export const nfrRevisionFile = "receipts/nfr-contract-revision.json";
/** Defines nfr Revision Submission. */
export const nfrRevisionSubmission = z.strictObject({ stateVersion: hash, parentSha256: hash, nfr: name });
const revisionPayload = z.strictObject({
  revision: z.literal(1), runId: z.string().regex(/^[\w-]+$/), parentSha256: hash,
  by: z.string().min(1), operator: z.string().min(1), delegatedBy: z.string().min(1), at: z.iso.datetime(),
  change: z.strictObject({ nfr: name, from: z.literal("assume"), to: z.literal("twin-mock"), twinModule: name }),
  ledger: z.strictObject({ completed: z.number().int().positive(), sha256: hash, candidate: commit }),
});
const revisionSchema = revisionPayload.extend({ sha256: hash });
type Revision = z.infer<typeof revisionSchema>;
type Contract = NonNullable<Awaited<ReturnType<typeof readNfrContract>>>;
/** Defines json Digest. */
export const jsonDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Returns revise Nfr Rules. */
export function reviseNfrRules(original: Contract, definition: NfrDefinition) {
  const oldChoice = original.choices.find(choice => choice.id === definition.id);
  const oldRule = original.rules.find(rule => rule.id === definition.id);
  if (oldChoice?.mode !== "assume" || oldRule?.mode !== "assume" || !definition.twinModule ||
      !nfrChoiceModesMatch(original.choices, original.rules)) return;
  const choice = { id: definition.id, mode: "twin-mock" } as const;
  const rule = resolveNfrChoices([definition], [choice])?.[0];
  if (!rule || oldRule.spec !== definition.defaultSpec || oldRule.verifier !== rule.verifier ||
      oldRule.assumedTwinModule || JSON.stringify(oldRule.banLegacyLibs) !== JSON.stringify(rule.banLegacyLibs)) return;
  return { choice, rule, rules: original.rules.map(row => row.id === rule.id ? rule : row) };
}

/** Resolve Nfr Revision. */
export function resolveNfrRevision(original: Contract | undefined, revision: Revision, spec: Playbook["spec"]) {
  const pdf = spec?.svfPdf;
  const definition = spec?.nfrSchema.find(row => row.id === revision.change.nfr);
  const revised = original && definition && reviseNfrRules(original, definition);
  if (!original || original.runId !== revision.runId || original.sha256 !== revision.parentSha256 ||
      !revised || pdf?.nfr !== revision.change.nfr || revised.rule.spec !== revision.change.twinModule)
    throw new Error("NFR revision is not bound to the original contract and declared playbook interface.");
  return { rules: revised.rules, packet: { sha256: revision.sha256, rule: revised.rule,
    interface: { protocol: pdf.protocol, endpoint: pdf.endpoint } } };
}

/** Returns completed Nfr Ledger. */
export async function completedNfrLedger(runDir: string, prefix?: number) {
  const location = path.join(runDir, "inventory/generation-slices");
  if (await realpath(location) !== location) throw new Error("Unexpected generation ledger.");
  const target = path.join(runDir, "target");
  if (await realpath(target) !== target || changedPaths(target).length)
    throw new Error("NFR revision requires a clean candidate.");
  const candidate = commit.parse(git(target, ["rev-parse", "HEAD"]));
  const files = (await readdir(location)).filter(file => /^[1-9]\d*\.json$/.test(file))
    .sort((a, b) => Number.parseInt(a) - Number.parseInt(b));
  if (!files.length || files.length > 10_000 || (prefix !== undefined && prefix > files.length))
    throw new Error("No complete generation prefix.");
  const entries = [];
  for (const [index, filename] of files.slice(0, prefix ?? files.length).entries()) {
    if (filename !== `${index + 1}.json`) throw new Error("Generation ledger is not contiguous.");
    const file = path.join(location, filename);
    if (await realpath(file) !== file) throw new Error("Unexpected ledger entry.");
    const entry = ledgerEntry.parse(JSON.parse(await readFile(file, "utf8")));
    git(target, ["merge-base", "--is-ancestor", entry.commit, candidate]);
    entries.push(entry);
  }
  return { completed: entries.length, sha256: jsonDigest(entries), candidate };
}

/** Read Nfr Revision. */
export async function readNfrRevision(runDir: string) {
  const file = path.join(runDir, nfrRevisionFile);
  try {
    if (await realpath(file) !== file) throw new Error("Unexpected NFR revision location.");
    const parsed = revisionSchema.parse(JSON.parse(await readFile(file, "utf8")));
    const { sha256, ...payload } = parsed;
    if (sha256 !== jsonDigest(payload) || parsed.runId !== path.basename(runDir))
      throw new Error("NFR revision integrity verification failed.");
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Returns append Nfr Revision. */
export async function appendNfrRevision(runDir: string, original: Contract, definition: NfrDefinition, by: string,
  delegation: z.infer<typeof nfrDelegation>): Promise<Revision | undefined> {
  const revised = reviseNfrRules(original, definition);
  if (!revised || original.runId !== delegation.runId || delegation.runId !== path.basename(runDir)) return;
  const parent = path.join(runDir, "receipts");
  if (await realpath(parent) !== parent) throw new Error("Unexpected NFR revision location.");
  const payload = revisionPayload.parse({
    revision: 1, runId: original.runId, parentSha256: original.sha256,
    by, operator: delegation.operator, delegatedBy: delegation.delegatedBy, at: new Date().toISOString(),
    change: { nfr: definition.id, from: "assume", to: "twin-mock", twinModule: revised.rule.spec },
    ledger: await completedNfrLedger(runDir),
  });
  const receipt = { ...payload, sha256: jsonDigest(payload) };
  const file = path.join(runDir, nfrRevisionFile);
  const temporary = path.join(parent, `.nfr-contract-revision-${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(receipt, null, 2), { flag: "wx", mode: 0o600 });
  try {
    await link(temporary, file);
    return receipt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await rm(temporary);
  }
}
