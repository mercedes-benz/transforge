// Implements legacy slice revision.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { changedPaths, git, writeJson } from "./fsutil.ts";
import { tableCoverage } from "./legacy-slice-coverage.ts";
import type { LegacySlice } from "./legacy-slices.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const ordinal = z.number().int().positive();
const ref = z.tuple([ordinal, z.number().int().nonnegative()]);
const requestSchema = z.strictObject({ firstUnstarted: ordinal, parentPlanSha256: hash });
const revisionSchema = requestSchema.extend({
  revision: z.literal(1), candidateSha: sha, targetRawPerSlice: z.literal(179_000),
  originalSliceCount: ordinal, revisedSliceCount: ordinal,
  groups: z.array(z.array(ref).nonempty()),
  covered: z.array(z.strictObject({ original: ref, unit: z.string(), coveredBy: ordinal, commit: sha, table: z.string(),
    schemaSha256: hash, evidence: z.array(z.strictObject({ file: z.string(), blob: sha })) })),
});
/** Defines revision Receipt. */
export const revisionReceipt = "receipts/generation-plan-revision.json";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Defines slice Plan Digest. */
export const slicePlanDigest = (slices: readonly { id: string }[]) => digest(slices.map(slice => slice.id));
const optional = (file: string) => readFile(file, "utf8").then(JSON.parse, (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
});
const summary = revisionSchema.omit({ groups: true, covered: true }).extend({ coveredPackets: z.number().int().nonnegative() });
/** Defines revision Summary. */
export const revisionSummary = revisionSchema.transform(({ groups: _groups, covered, ...fields }) =>
  summary.parse({ ...fields, coveredPackets: covered.length }));

/** Returns revise Legacy Slices. */
export async function reviseLegacySlices(runDir: string, original: LegacySlice[], prompt: string, uncachedCap: number) {
  const requestFile = path.join(runDir, "receipts", "generation-replan-request.json");
  const receiptFile = path.join(runDir, revisionReceipt);
  const contents = await optional(requestFile);
  if (contents === undefined) return { slices: original, coveredUnits: [] as string[], firstUnstarted: Infinity };
  const request = requestSchema.parse(contents);
  const prior = await optional(receiptFile);
  const prefix = original.slice(0, request.firstUnstarted - 1);
  if (slicePlanDigest(original) !== request.parentPlanSha256 || request.firstUnstarted > original.length)
    throw new Error("Replan request does not match the frozen slice plan.");
  const packet = ([index, offset]: z.infer<typeof ref>) => {
    const value = original[index - 1]?.input.work[offset];
    if (!value) throw new Error("Invalid packet in generation plan revision.");
    return value;
  };
  const estimate = (input: LegacySlice["input"]) => Math.ceil(1.65 *
    (Math.ceil(uncachedCap * 0.2) + Buffer.byteLength(prompt) + 2 * Buffer.byteLength(JSON.stringify(input))));
  const payload = (group: z.infer<typeof ref>[]) => ({ ...original[group[0]![0] - 1]!.input, work: group.map(packet) });
  let receipt: z.infer<typeof revisionSchema>;
  if (prior !== undefined) receipt = revisionSchema.parse(prior);
  else {
    const target = path.join(runDir, "target"), ledger = path.join(runDir, "inventory", "generation-slices");
    if (changedPaths(target).length) throw new Error("Cannot revise a plan against a dirty candidate.");
    const candidateSha = git(target, ["rev-parse", "HEAD"]);
    const completed = new Map<string, { entry: LegacySlice["input"]["work"][number]; slice: number; commit: string }[]>();
    for (const [i, slice] of prefix.entries()) {
      const record = z.object({ id: hash, status: z.literal("generated"), commit: sha })
        .parse(await optional(path.join(ledger, `${i + 1}.json`)));
      if (record.id !== slice.id) throw new Error("Replan prefix differs from the completed ledger.");
      git(target, ["merge-base", "--is-ancestor", record.commit, candidateSha]);
      for (const entry of slice.input.work) {
        const items = completed.get(entry.unit.id) ?? [];
        items.push({ entry, slice: i + 1, commit: record.commit });
        completed.set(entry.unit.id, items);
      }
    }
    const groups: z.infer<typeof ref>[][] = [], covered: z.infer<typeof revisionSchema>["covered"] = [];
    for (const [j, slice] of original.slice(prefix.length).entries()) {
      const index = prefix.length + j + 1;
      if (await optional(path.join(ledger, `${index}.json`)) !== undefined)
        throw new Error("Replan would replace a completed slice.");
      const remaining: z.infer<typeof ref>[] = [];
      for (const [offset, entry] of slice.input.work.entries()) {
        const original: z.infer<typeof ref> = [index, offset];
        let found = false;
        for (const previous of completed.get(entry.unit.id) ?? []) {
          const proof = tableCoverage(target, entry, previous.entry, previous.commit, candidateSha);
          if (!proof) continue;
          covered.push({ original, unit: entry.unit.id, coveredBy: previous.slice, commit: previous.commit, ...proof });
          found = true;
          break;
        }
        if (!found) remaining.push(original);
      }
      if (!remaining.length) continue;
      const last = groups.at(-1);
      const merged = last && [...last, ...remaining];
      if (merged && new Set(merged.map(ref => packet(ref).unit.id)).size === 1 &&
        estimate(payload(merged)) <= uncachedCap) groups[groups.length - 1] = merged;
      else groups.push(remaining);
    }
    receipt = revisionSchema.parse({ ...request, revision: 1, candidateSha, targetRawPerSlice: 179_000,
      originalSliceCount: original.length, revisedSliceCount: prefix.length + groups.length, groups, covered });
    await writeJson(receiptFile + ".tmp", receipt);
    await rename(receiptFile + ".tmp", receiptFile);
  }
  if (receipt.firstUnstarted !== request.firstUnstarted || receipt.parentPlanSha256 !== request.parentPlanSha256 ||
    receipt.originalSliceCount !== original.length || receipt.revisedSliceCount !== prefix.length + receipt.groups.length)
    throw new Error("Stored generation plan revision does not match its request.");
  const seen = new Set([...receipt.groups.flat(), ...receipt.covered.map(row => row.original)].map(ref => ref.join(":")));
  const expected = original.slice(prefix.length).flatMap((slice, i) => slice.input.work.map((_, j) => `${prefix.length + i + 1}:${j}`));
  if (seen.size !== expected.length || !expected.every(ref => seen.has(ref)) ||
    receipt.groups.flat().length + receipt.covered.length !== seen.size)
    throw new Error("Stored generation plan revision does not account for every suffix packet exactly once.");
  const suffix = receipt.groups.map(group => {
    const input = payload(group);
    return { input, id: digest({ input, prompt }), estimatedRawTokens: estimate(input) };
  });
  const pending = new Set(suffix.flatMap(slice => slice.input.work.map(entry => entry.unit.id)));
  return { slices: [...prefix, ...suffix], coveredUnits: [...new Set(receipt.covered.map(row => row.unit))].filter(unit => !pending.has(unit)),
    firstUnstarted: request.firstUnstarted };
}
