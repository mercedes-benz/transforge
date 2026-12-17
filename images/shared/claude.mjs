// Implements claude.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { enforceContextManifest } from "./context-manifest.mjs";
import { dirs, rawTokenBudget, readPrompt, readTask, writeOutputs } from "./contract.mjs";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Returns claude Outcome. */
export function claudeOutcome(code, stdout, budget) {
  let result;
  try { result = JSON.parse(stdout); } catch { /* The CLI did not finish a result. */ }
  const usage = {
    input: count(result?.usage?.input_tokens) + count(result?.usage?.cache_creation_input_tokens) +
      count(result?.usage?.cache_read_input_tokens),
    cached: count(result?.usage?.cache_read_input_tokens),
    output: count(result?.usage?.output_tokens),
  };
  const exceeded = budget > 0 && usage.input + usage.output > budget;
  const completed = code === 0 && result?.type === "result" && result.subtype === "success" && result.is_error === false;
  return { status: exceeded ? "budget-exceeded" : completed ? "completed" : "failed", usage };
}

/** Run Claude. */
export async function runClaude({ prompt, key, model, workspace, budget, startedAt, launch = spawn }) {
  let outcome = claudeOutcome(1, "", budget);
  let summary = "Claude credential missing.";
  if (key) {
    summary = "Claude Code did not complete the turn.";
    const args = ["--print", "--output-format", "json", "--no-session-persistence", "--setting-sources", "user",
      "--permission-mode", "acceptEdits", "--tools", "Read,Glob,Grep,Edit,Write"];
    if (model) args.push("--model", model);
    const child = launch("claude", args, {
      cwd: workspace, stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        ANTHROPIC_API_KEY: key, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    });
    let stdout = "";
    child.stdout.on("data", chunk => {
      stdout += chunk;
      if (stdout.length > 1_048_576) { stdout = ""; child.kill("SIGKILL"); }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    const code = await new Promise(resolve => {
      child.once("error", () => resolve(1));
      child.once("close", resolve);
    });
    outcome = claudeOutcome(code, stdout, budget);
    if (outcome.status === "completed") summary = "Claude Code completed the agent turn.";
    else if (outcome.status === "budget-exceeded") summary = "Claude Code exceeded the turn's raw-token budget.";
  }
  return { status: outcome.status, summary, receipt: { runtime: "claude-code", model: model || "default",
    usage: outcome.usage, startedAt, finishedAt: new Date().toISOString() } };
}

function mountedContext() {
  return ["agent", "skills"].flatMap(dir => {
    const root = `/tf4/${dir}`;
    return (readdirSync(root, { throwIfNoEntry: false }) ?? [])
      .filter(name => /^[a-z0-9][a-z0-9.-]*\.(md|yaml)$/.test(name)).sort()
      .map(name => `${name}:\n${readFileSync(`${root}/${name}`, "utf8")}`);
  }).join("\n\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  enforceContextManifest("claude-code");
  const task = readTask();
  const mounted = "/tf4/prompts/prompt.md";
  let prompt;
  try { prompt = readFileSync(mounted, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; prompt = readPrompt(); }
  const context = mountedContext();
  const result = await runClaude({ prompt: context ? `${context}\n\n${prompt}` : prompt,
    key: process.env.ANTHROPIC_API_KEY, model: process.env.CLAUDE_MODEL,
    workspace: dirs.workspace, budget: rawTokenBudget() || task.budgets?.perTurnRawTokens || 0,
    startedAt: new Date().toISOString() });
  writeOutputs(result);
  process.exitCode = result.status === "completed" ? 0 : 1;
}
