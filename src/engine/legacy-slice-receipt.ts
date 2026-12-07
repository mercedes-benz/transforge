// Reads generation receipts from commits that modified source files.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { git } from "./fsutil.ts";
import { sourceFile } from "./legacy-slice-workspace.ts";

const sliceReceipt = z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/), usage: z.strictObject({
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), rawTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
}) });
/** Reads and validates a source-changing slice commit receipt. */
export function readSliceCommit(target: string, commit: string) {
  try {
    if (!git(target, ["diff-tree", "--no-commit-id", "--diff-filter=AM", "--name-only", "-z", "-r", commit])
      .split("\0").some(file => sourceFile.test(file))) return;
    return sliceReceipt.parse(JSON.parse(git(target, ["show", "-s", "--format=%b", commit])));
  } catch { return; }
}
