// Implements legacy plan v2.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { takeoverBudgetEstimate } from "../agents/agent.ts";
import { defaultGenerationCap, maxGenerationCap, readGenerationBudget } from "./generation-budget.ts";
import { revisionReceipt, slicePlanDigest } from "./legacy-slice-revision.ts";
import type { LegacySlice, Packet } from "./legacy-slices.ts";
import { completedNfrLedger, jsonDigest, type readNfrRevision, type resolveNfrRevision } from "./nfr-contract-revision.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const counter = z.number().int().nonnegative();
const ref = z.tuple([counter, counter]);
/** Plan V2 File. */
export const planV2File = "receipts/generation-plan-revision-2.json";
const payload = z.strictObject({
  revision: z.literal(2), parentReceiptSha256: hash, parentPlanSha256: hash, nfrRevisionSha256: hash,
  completed: counter.min(1), ledgerSha256: hash, prefixPlanSha256: hash,
  suffixPlanSha256: hash, groups: z.array(z.array(ref).nonempty()).nonempty(), cap: counter.min(1),
  projectedRawTokens: counter.max(maxGenerationCap), generationRawTokens: counter, spent: counter,
  retryReserve: counter, wavePatchReserve: counter, finalPatchReserve: counter, dispatchProofReserve: counter,
});
const receiptSchema = payload.extend({ sha256: hash });
type Revision = NonNullable<Awaited<ReturnType<typeof readNfrRevision>>>;
type Revised = ReturnType<typeof resolveNfrRevision>;
const read = (file: string) => readFile(file, "utf8").then(JSON.parse);

/** Read Plan V2. */
export async function readPlanV2(runDir: string, revision: Revision) {
  const receipt = receiptSchema.parse(await read(path.join(runDir, planV2File)));
  const { sha256, ...content } = receipt;
  if (sha256 !== jsonDigest(content) || receipt.nfrRevisionSha256 !== revision.sha256 ||
      receipt.completed !== revision.ledger.completed || receipt.ledgerSha256 !== revision.ledger.sha256)
    throw new Error("Generation plan revision 2 is not bound to the NFR revision and completed ledger.");
  const first = await completedNfrLedger(runDir, receipt.completed);
  if (first.sha256 !== receipt.ledgerSha256)
    throw new Error("Generation plan revision 2 ledger prefix changed.");
  const budget = (await readGenerationBudget(runDir))?.perRunRawTokens ?? defaultGenerationCap;
  if (receipt.projectedRawTokens > budget)
    throw new Error(`Projected plan usage ${receipt.projectedRawTokens} exceeds ${budget.toLocaleString("en-US")} raw tokens.`);
  return receipt;
}

const suffixRefs = (prior: LegacySlice[], completed: number): z.infer<typeof ref>[] =>
  prior.slice(completed).flatMap((slice, index) => slice.input.work.map<z.infer<typeof ref>>((_, offset) => [completed + index, offset]));

function reconstruct(prior: LegacySlice[], revised: Revised, prompt: string, budget: number) {
  return (refs: z.infer<typeof ref>[]) => {
    const base = prior[refs[0]![0]]!.input;
    const work: Packet[] = refs.map(([index, offset]) => prior[index]!.input.work[offset]!);
    const input = { ...base, rules: revised.rules, work, nfrRevision: revised.packet };
    return { input, id: jsonDigest({ input, prompt }), estimatedRawTokens: Math.ceil(1.65 *
      (Math.ceil(budget * 0.2) + Buffer.byteLength(prompt) + 2 * Buffer.byteLength(JSON.stringify(input)))) };
  };
}

/** Returns use Plan V2. */
export async function usePlanV2(runDir: string, prior: LegacySlice[], revised: Revised, revision: Revision,
  prompt: string, budget: number) {
  const receipt = await readPlanV2(runDir, revision);
  const prefix = prior.slice(0, receipt.completed);
  if (receipt.parentReceiptSha256 !== jsonDigest(await read(path.join(runDir, revisionReceipt))) ||
      receipt.parentPlanSha256 !== slicePlanDigest(prior) || receipt.prefixPlanSha256 !== slicePlanDigest(prefix) ||
      jsonDigest(receipt.groups.flat()) !== jsonDigest(suffixRefs(prior, receipt.completed)))
    throw new Error("Generation plan revision 2 is not an exact re-pack of the parent suffix.");
  const suffix = receipt.groups.map(reconstruct(prior, revised, prompt, budget));
  if (slicePlanDigest(suffix) !== receipt.suffixPlanSha256 || suffix.some(slice => slice.estimatedRawTokens > receipt.cap))
    throw new Error("Generation plan revision 2 suffix does not match its binding.");
  return { slices: [...prefix, ...suffix], firstUnstarted: receipt.completed + 1 };
}

const usage = z.union([
  z.object({ id: hash, recoveredByTakeover: z.literal(true), usage: z.never().optional() }),
  z.object({ id: hash, takeoverEstimate: takeoverBudgetEstimate, usage: z.never().optional() }),
  z.object({ id: hash, usage: z.object({ rawTokens: counter, cachedInputTokens: counter.default(0) }), takeoverEstimate: z.never().optional() }),
]);

/** Bind Plan V2. */
export async function bindPlanV2(runDir: string, prior: LegacySlice[], revised: Revised, revision: Revision,
  prompt: string, budget: number, rawCap: number, spent: number, dispatchProofTurns: number) {
  const ledger = await completedNfrLedger(runDir);
  if (jsonDigest(ledger) !== jsonDigest(revision.ledger))
    throw new Error("Generation plan revision 2 requires the exact NFR revision checkpoint.");
  const parent = await read(path.join(runDir, revisionReceipt));
  const from = z.object({ firstUnstarted: counter.min(1) }).parse(parent).firstUnstarted - 1;
  let totalRaw = 0, totalEstimate = 0, maxRaw = 0, maxUncached = 0;
  for (const [index, slice] of prior.slice(0, ledger.completed).entries()) {
    const record = usage.parse(await read(path.join(runDir, "inventory/generation-slices", `${index + 1}.json`)));
    if (slice.id !== record.id) throw new Error("Generation plan revision 2 would replace a completed slice.");
    if (index < from || !record.usage) continue;
    const { rawTokens, cachedInputTokens } = record.usage;
    totalRaw += rawTokens;
    totalEstimate += slice.estimatedRawTokens;
    maxRaw = Math.max(maxRaw, rawTokens / slice.estimatedRawTokens);
    maxUncached = Math.max(maxUncached, (rawTokens - cachedInputTokens) / slice.estimatedRawTokens);
  }
  if (!totalEstimate || !maxUncached) throw new Error("No measured suffix calibration is available.");
  const cap = Math.floor(Math.min(budget / maxUncached, rawCap / maxRaw));
  const make = reconstruct(prior, revised, prompt, budget);
  const groups: z.infer<typeof ref>[][] = [];
  for (const entry of suffixRefs(prior, ledger.completed)) {
    const last = groups.at(-1);
    if (make([entry]).estimatedRawTokens > cap) throw new Error("A suffix packet exceeds the calibrated token limit.");
    if (last && make([...last, entry]).estimatedRawTokens <= cap) last.push(entry);
    else groups.push([entry]);
  }
  const suffix = groups.map(make);
  const generationRawTokens = Math.ceil(suffix.reduce((sum, slice) => sum + slice.estimatedRawTokens, 0) * totalRaw / totalEstimate);
  const retryReserve = 2 * rawCap, finalPatchReserve = 2 * rawCap;
  const dispatchProofReserve = dispatchProofTurns * rawCap;
  const wavePatchReserve = Math.ceil((groups.length + dispatchProofTurns) / 8) * 2 * rawCap;
  const projectedRawTokens = spent + generationRawTokens + retryReserve + dispatchProofReserve + wavePatchReserve + finalPatchReserve;
  const limit = (await readGenerationBudget(runDir))?.perRunRawTokens ?? defaultGenerationCap;
  if (projectedRawTokens > limit) throw new Error(`Projected plan usage ${projectedRawTokens} exceeds ${limit.toLocaleString("en-US")} raw tokens.`);
  const content = payload.parse({ revision: 2, cap, completed: ledger.completed, ledgerSha256: ledger.sha256,
    parentReceiptSha256: jsonDigest(parent), parentPlanSha256: slicePlanDigest(prior), nfrRevisionSha256: revision.sha256,
    prefixPlanSha256: slicePlanDigest(prior.slice(0, ledger.completed)), suffixPlanSha256: slicePlanDigest(suffix),
    groups, projectedRawTokens, generationRawTokens, spent, retryReserve, wavePatchReserve, finalPatchReserve, dispatchProofReserve });
  const receipt = { ...content, sha256: jsonDigest(content) };
  await writeFile(path.join(runDir, planV2File), JSON.stringify(receipt, null, 2), { flag: "wx" });
  return receipt;
}
