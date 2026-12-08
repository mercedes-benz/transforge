// Implements contract.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// Container contract shared by every agent runtime image. Plain ESM, no dependencies.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

/** Defines dirs. */
export const dirs = { input: "/work/input", workspace: "/work/workspace", output: "/work/output" };
/** Read Task. */
export const readTask = () => JSON.parse(readFileSync(`${dirs.input}/task.json`, "utf8"));
/** Read Prompt. */
export const readPrompt = () => readFileSync(`${dirs.input}/prompt.md`, "utf8");
/** Defines raw Token Budget. */
export const rawTokenBudget = () => Number(process.env.RAW_TOKEN_BUDGET || 0);
/** Select Model. */
export const selectModel = (slot, env = process.env) =>
  (slot === "secondary" && env.CODEX_SECONDARY_MODEL) || env.CODEX_MODEL;

/** Sums input+output tokens from any JSON event carrying a usage object. */
export function usageFromEvents(lines) {
  let input = 0, cached = 0, output = 0;
  for (const line of lines) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const usage = event.usage ?? event.msg?.info?.total_token_usage;
    if (!usage) continue;
    const i = Number(usage.input_tokens), o = Number(usage.output_tokens);
    if (Number.isFinite(i) && Number.isFinite(o)) { input = Math.max(input, i); output = Math.max(output, o); cached = Math.max(cached, Number(usage.cached_input_tokens) || 0); }
  }
  return { input, cached, output };
}

/** Write Outputs. */
export function writeOutputs({ status, summary, receipt }, output = dirs.output) {
  mkdirSync(output, { recursive: true });
  writeFileSync(`${output}/result.json`, JSON.stringify({ status, summary }, null, 2));
  writeFileSync(`${output}/receipt.json`, JSON.stringify(receipt, null, 2));
}
