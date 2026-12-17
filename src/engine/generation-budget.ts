// Implements generation budget.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AgentBudget } from "../agents/agent.ts";

/** Defines default Generation Cap. */
export const defaultGenerationCap = 80_000_000;
/** Defines max Generation Cap. */
export const maxGenerationCap = 150_000_000;
const headroomPercent = z.number().int().min(0).max(100);
const rawTokens = z.number().int().positive();
/** Defines generation Budget Settings. */
export const generationBudgetSettings = z.union([
  z.strictObject({ headroomPercent }),
  z.strictObject({ perRunRawTokens: rawTokens.max(maxGenerationCap), perTurnRawCeiling: rawTokens.optional() }),
]);

/** Defines generation Budget Receipt. */
export const generationBudgetReceipt = z.strictObject({
  sliceCount: z.number().int().positive(),
  estimatedRawTokens: z.number().int().positive(),
  headroomPercent: headroomPercent.optional(),
  perRunRawTokens: rawTokens,
  perTurnRawTokens: rawTokens,
  perTurnUncachedTokens: rawTokens.optional(),
});

/** Defines generation Budget File. */
export const generationBudgetFile = "receipts/generation-budget.json";
const revisionFile = "receipts/generation-budget-revision.json";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.strictObject({ revision: z.literal(1), parentSha256: hash, perRunRawTokens: rawTokens.max(maxGenerationCap), sha256: hash });
type Allowance = z.infer<typeof generationBudgetReceipt>;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const read = (file: string) => readFile(file, "utf8").then(JSON.parse, (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return undefined;
});

/** Read Generation Budget. */
export async function readGenerationBudget(runDir: string) {
  const [base, amendment] = await Promise.all([read(path.join(runDir, generationBudgetFile)), read(path.join(runDir, revisionFile))]);
  if (base === undefined && amendment === undefined) return undefined;
  const parent = generationBudgetReceipt.parse(base);
  if (amendment === undefined) return parent;
  const { sha256, ...content } = revision.parse(amendment);
  if (sha256 !== digest(content) || content.parentSha256 !== digest(parent) ||
      content.perRunRawTokens <= parent.perRunRawTokens)
    throw new Error("Generation budget revision failed its parent binding.");
  return { ...parent, perRunRawTokens: content.perRunRawTokens };
}

/** Apply Generation Budget. */
export async function applyGenerationBudget(runDir: string, original: Allowance, configured: Allowance) {
  const { perRunRawTokens, ...plan } = generationBudgetReceipt.parse(configured);
  const { perRunRawTokens: priorRaw, ...prior } = generationBudgetReceipt.parse(original);
  if (plan.perTurnRawTokens !== prior.perTurnRawTokens || plan.perTurnUncachedTokens !== prior.perTurnUncachedTokens)
    throw new Error("An active generation budget increase cannot change turn caps.");
  if (digest(plan) !== digest(prior) || perRunRawTokens < priorRaw || perRunRawTokens > maxGenerationCap)
    throw new Error("Invalid configured revision to the generation budget.");
  const persisted = generationBudgetReceipt.parse(await read(path.join(runDir, generationBudgetFile)));
  if (digest(persisted) !== digest(generationBudgetReceipt.parse(original)))
    throw new Error("Generation budget receipt failed its checkpoint binding.");
  if (perRunRawTokens !== priorRaw) {
    const content = { revision: 1, parentSha256: digest(persisted), perRunRawTokens };
    await writeFile(path.join(runDir, revisionFile), JSON.stringify({ ...content, sha256: digest(content) }, null, 2),
      { flag: "wx" }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  }
  const effective = await readGenerationBudget(runDir);
  if (effective?.perRunRawTokens !== perRunRawTokens) throw new Error("Generation budget does not match the configured revision.");
  return effective;
}

/** Returns remaining Wave Patches. */
export async function remainingWavePatches(runDir: string, allowance: AgentBudget, reservedRawTokens: number) {
  const directory = path.join(runDir, "receipts");
  const receipt = z.object({ runTotalRawTokens: z.number().int().nonnegative() });
  let spent = 0;
  for (const file of await readdir(directory)) {
    if (!/^\d{3,}-[\w-]+\.json$/.test(file)) continue;
    spent = Math.max(spent, receipt.parse(await read(path.join(directory, file))).runTotalRawTokens);
  }
  return Math.max(0, Math.min(2, Math.floor((allowance.perRunRawTokens - spent - reservedRawTokens) / allowance.perTurnRawTokens)));
}

/** Returns planned Generation Budget. */
export function plannedGenerationBudget(estimates: readonly number[], perTurnRawTokens: number,
  settings: z.infer<typeof generationBudgetSettings>) {
  const estimatedRawTokens = estimates.reduce((total, estimate) => total + estimate, 0);
  const allowance = "perRunRawTokens" in settings ? {
    perRunRawTokens: settings.perRunRawTokens,
    ...(settings.perTurnRawCeiling !== undefined && { perTurnUncachedTokens: perTurnRawTokens }),
  } : {
    headroomPercent: settings.headroomPercent,
    perRunRawTokens: Math.ceil(estimatedRawTokens * (100 + settings.headroomPercent) / 100),
  };
  const ceiling = "perTurnRawCeiling" in settings ? settings.perTurnRawCeiling : undefined;
  if (ceiling !== undefined && ceiling < perTurnRawTokens) throw new Error("The raw ceiling cannot be below the uncached token cap.");
  return generationBudgetReceipt.parse({ sliceCount: estimates.length, estimatedRawTokens,
    perTurnRawTokens: ceiling ?? perTurnRawTokens, ...allowance });
}
