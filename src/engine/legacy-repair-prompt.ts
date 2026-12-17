// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { renderPrompt, type ReceiptAsset } from "../agents/assets.ts";
import { writeJson } from "./fsutil.ts";
import { copyWorkspaceInputs } from "./legacy-slice-workspace.ts";
import type { LegacySlice, SlicePlan } from "./legacy-slices.ts";

/** Mount the reviewed repair evidence without modifying the candidate or the frozen plan. */
export async function mountLegacyRepairEvidence(input: string, source: string, plan: SlicePlan,
  slices: readonly LegacySlice[]) {
  const contract = path.join(input, "contract");
  await mkdir(path.join(input, "legacy"), { recursive: true });
  await writeJson(path.join(contract, "repair.json"), {
    entryPoints: plan.entryPoints, schema: plan.schema, fossMapping: plan.decisions?.fossMapping,
    packets: slices.map(({ input: { work } }, i) => ({
      file: `repair/${i + 1}.json`, units: [...new Set(work.map(({ unit }) => unit.id))],
    })),
  });
  for (const [i, { input: { work } }] of slices.entries())
    await writeJson(path.join(contract, "repair", `${i + 1}.json`), work);
  await copyWorkspaceInputs(source, path.join(input, "legacy"),
    new Set(slices.flatMap(({ input: { work } }) => work.flatMap(({ context }) => context.map(({ path }) => path)))));
}

export const repairEvidenceInstructions =
  "\n\nThe frozen repair evidence is read-only at /work/input/contract/repair.json. " +
  "Use its entry points, schema, and approved mappings. Read only the packet files relevant to the reported failures; " +
  "consult their cited legacy files under /work/input/legacy as needed. Do not infer missing behavior or change the contract.";

/** Append the compile-only checklist if the receipt includes it. */
export async function appendCompileChecklist(prompt: string, assets?: ReceiptAsset[]) {
  const name = "compile-only-checklist-v2";
  if (assets && !assets.some(item => item.path === `prompts/${name}.hbs`)) return prompt;
  return prompt + "\n\n" + await renderPrompt(name, {}, assets);
}
