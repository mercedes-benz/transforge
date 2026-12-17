// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { lstat, opendir } from "node:fs/promises";
import path from "node:path";
import { executionPolicy } from "../config/env.ts";
import type { TurnSpec } from "./crossplane.ts";

export async function checkFiles(roots: string[], limits = executionPolicy().limits) {
  let bytes = 0, files = 0;
  async function visit(file: string): Promise<void> {
    const entry = await lstat(file);
    if (++files > limits.files) throw new Error("Agent file count exceeds execution policy.");
    if (entry.isDirectory()) {
      for await (const child of await opendir(file))
        if (child.name !== ".git" && child.name !== "node_modules") await visit(path.join(file, child.name));
    } else if (entry.isFile()) {
      bytes += entry.size;
      if (entry.size > limits.fileBytes || bytes > limits.codeBytes) throw new Error("Agent file bytes exceed execution policy.");
    }
  }
  for (const root of roots) await visit(root);
}

export async function checkTurn(spec: TurnSpec, prompt: string) {
  const policy = executionPolicy();
  if (!policy.runtimes.includes(spec.runtime)) throw new Error("Agent runtime rejected by execution policy.");
  if (spec.runtime === "codex" && spec.task.models &&
      Object.values(spec.task.models).some(value => !Object.values(policy.models).includes(value)))
    throw new Error("Codex model rejected by execution policy.");
  if (Buffer.byteLength(prompt) > policy.limits.promptBytes) throw new Error("Agent prompt exceeds execution policy.");
  if (!Number.isSafeInteger(spec.budget) || spec.budget < 0 || spec.budget > policy.limits.turnTokens ||
      (spec.uncachedBudget !== undefined && (!Number.isSafeInteger(spec.uncachedBudget) ||
      spec.uncachedBudget < 0 || spec.uncachedBudget > policy.limits.turnTokens)))
    throw new Error("Agent token budget exceeds execution policy.");
  await checkFiles([...(spec.workspace ? [spec.workspace] : []), ...Object.values(spec.copies ?? {})], policy.limits);
  return policy;
}
