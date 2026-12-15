// Reads generation receipts from commits that modified source files.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { takeoverBudgetEstimate } from "../agents/agent.ts";
import { git } from "./fsutil.ts";
import { sourceFile, staticWebAsset } from "./legacy-slice-workspace.ts";

const id = z.string().regex(/^[a-f0-9]{64}$/);
const sliceReceipt = z.union([z.strictObject({ id, recoveredByTakeover: z.literal(true) }),
  z.strictObject({ id, takeoverEstimate: takeoverBudgetEstimate }).transform(({ id }) => ({ id, recoveredByTakeover: true as const })),
  z.strictObject({ id, usage: z.strictObject({
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), rawTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  }) })]);
/** Reads and validates the receipt of a slice commit that changed source files or static web assets. */
export function readSliceCommit(target: string, commit: string) {
  try {
    if (!git(target, ["diff-tree", "--no-commit-id", "--diff-filter=AM", "--name-only", "-z", "-r", commit])
      .split("\0").some(file => sourceFile.test(file) || staticWebAsset.test(file))) return;
    return sliceReceipt.parse(JSON.parse(git(target, ["show", "-s", "--format=%b", commit])));
  } catch { return; }
}
