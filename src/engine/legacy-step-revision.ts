// Implements legacy step revision.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { changedPaths, git } from "./fsutil.ts";
import { defaultGenerationCap, readGenerationBudget } from "./generation-budget.ts";
import { slicePlanDigest } from "./legacy-slice-revision.ts";
import { splitGenerationSlice, type LegacySlice } from "./legacy-slices.ts";
import { jsonDigest } from "./nfr-contract-revision.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const ordinal = z.number().int().positive();
const attemptName = /^(\d{3,})-([\w-]+)\.json$/;
const attempt = z.object({ label: z.string(), stoppedForStepLimit: z.boolean().optional(), stoppedForBudget: z.boolean(),
  runTotalRawTokens: z.number().int().nonnegative(), perTurnRawTokens: ordinal });
const binding = z.strictObject({ name: z.string().regex(attemptName), sha256: hash });
const receipt = z.strictObject({ revision: ordinal, parentSha256: hash, planSha256: hash, slice: ordinal, replaced: hash,
  replacements: z.array(hash).min(2), ledger: z.array(hash), candidate: commit, attempts: z.tuple([binding, binding]),
  spent: z.number().int().nonnegative(), projectedRawTokens: ordinal, sha256: hash });
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const sequence = (name: string) => Number(attemptName.exec(name)?.[1]);
const filenames = (directory: string) => readdir(directory).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return [];
});

/** Returns revise Generation Step Limit. */
export async function reviseGenerationStepLimit(runDir: string, slices: LegacySlice[], prompt: string, budget: number) {
  const root = path.join(runDir, "receipts"), directory = path.join(root, "generation-step-revisions");
  const versions = (await filenames(directory)).filter(name => /^[1-9]\d*\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
  const turns = (await filenames(root)).filter(name => attemptName.test(name)).sort((a, b) => sequence(a) - sequence(b));
  const ledger = path.join(runDir, "inventory", "generation-slices"), target = path.join(runDir, "target");
  const entries = (await filenames(ledger)).filter(name => /^[1-9]\d*\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
  let parent = slicePlanDigest(slices), minimumSequence = 0;
  async function readAttempts(names: string[], slice: number) {
    if (names.length !== 2 || sequence(names[0]!) + 1 !== sequence(names[1]!) || sequence(names[0]!) <= minimumSequence ||
        names.some(name => attemptName.exec(name)?.[2] !== `enterprise-generate-${slice}`)) return;
    const records = await Promise.all(names.map(async name => {
      const raw = await readFile(path.join(root, name), "utf8");
      return { name, sha256: sha256(raw), result: attempt.parse(JSON.parse(raw)) };
    }));
    if (records.every(({ result }) => result.label === `enterprise-generate-${slice}` &&
        result.stoppedForStepLimit && !result.stoppedForBudget)) return records;
  }
  async function ledgerDigests(count: number, ancestor: string) {
    if (entries.length < count) throw new Error("Generation step revision has missing ledger entries.");
    return Promise.all(slices.slice(0, count).map(async (planned, index) => {
      const name = `${index + 1}.json`, file = path.join(ledger, name);
      if (entries[index] !== name || await realpath(file) !== file) throw new Error("Invalid completed generation ledger.");
      const raw = await readFile(file, "utf8");
      const entry = z.object({ id: hash, commit, status: z.literal("generated") }).parse(JSON.parse(raw));
      if (entry.id !== planned.id) throw new Error("Completed ledger differs from the generation plan.");
      git(target, ["merge-base", "--is-ancestor", entry.commit, ancestor]);
      return sha256(raw);
    }));
  }
  const replacement = (index: number, parts: LegacySlice[]) => [...slices.slice(0, index), ...parts, ...slices.slice(index + 1)];
  for (const [index, name] of versions.entries()) {
    const { sha256, ...content } = receipt.parse(JSON.parse(await readFile(path.join(directory, name), "utf8")));
    const split = content.slice - 1;
    const base = slices[split];
    if (name !== `${index + 1}.json` || content.revision !== index + 1 || sha256 !== jsonDigest(content) ||
        content.parentSha256 !== parent || content.replaced !== base?.id || content.ledger.length !== split)
      throw new Error("Invalid generation step revision lineage.");
    git(target, ["merge-base", "--is-ancestor", content.candidate, "HEAD"]);
    const parts = splitGenerationSlice(base, prompt, budget);
    const next = replacement(split, parts);
    const attempts = await readAttempts(content.attempts.map(row => row.name), content.slice);
    if (!attempts || attempts.some((row, i) => row.sha256 !== content.attempts[i]!.sha256) ||
        jsonDigest(await ledgerDigests(split, content.candidate)) !== jsonDigest(content.ledger) ||
        jsonDigest(parts.map(part => part.id)) !== jsonDigest(content.replacements) || slicePlanDigest(next) !== content.planSha256)
      throw new Error("Generation step revision failed its evidence binding.");
    slices = next;
    parent = sha256;
    minimumSequence = sequence(attempts[1]!.name);
  }
  const index = entries.length, base = slices[index];
  if (!base) return slices;
  const attempts = await readAttempts(turns.slice(-2), index + 1);
  if (!attempts) return slices;
  const parts = splitGenerationSlice(base, prompt, budget);
  if (!parts.length) throw new Error(`Generation slice ${index + 1} has no smaller unit or packet boundary.`);
  if (changedPaths(target).length) throw new Error("Cannot re-split generation against a dirty candidate.");
  const candidate = git(target, ["rev-parse", "HEAD"]);
  const next = replacement(index, parts);
  const allowance = await readGenerationBudget(runDir);
  const latest = attempts[1]!.result;
  const remaining = next.length - index;
  const projectedRawTokens = latest.runTotalRawTokens + (remaining + 2 * Math.ceil(remaining / 8) + 2) *
    (allowance?.perTurnRawTokens ?? latest.perTurnRawTokens);
  const cap = allowance?.perRunRawTokens ?? defaultGenerationCap;
  if (projectedRawTokens > cap)
    throw new Error(`Projected re-split usage ${projectedRawTokens} exceeds ${cap} raw tokens.`);
  const content = { revision: versions.length + 1, parentSha256: parent, planSha256: slicePlanDigest(next), slice: index + 1,
    replaced: base.id, replacements: parts.map(part => part.id), ledger: await ledgerDigests(index, candidate), candidate,
    attempts: attempts.map(({ name, sha256 }) => ({ name, sha256 })), spent: latest.runTotalRawTokens, projectedRawTokens };
  const entry = receipt.parse({ ...content, sha256: jsonDigest(content) });
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(path.join(directory, ".pending-"));
  const file = path.join(staging, "receipt.json");
  try {
    await writeFile(file, JSON.stringify(entry, null, 2));
    await link(file, path.join(directory, `${entry.revision}.json`));
  } finally { await rm(staging, { recursive: true, force: true }); }
  return next;
}
