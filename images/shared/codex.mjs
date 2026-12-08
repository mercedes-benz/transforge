// Implements codex.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { clearInterval, setInterval } from "node:timers";
import { dirs, rawTokenBudget, readPrompt, readTask, selectModel, usageFromEvents, writeOutputs } from "./contract.mjs";
import { codexStepLimit, codexTelemetry } from "./codex-telemetry.mjs";

const startedAt = new Date().toISOString();
const task = readTask();
const { CODEX_BASE_URL } = process.env;
const selectedModel = task.models?.[task.modelSlot ?? "primary"];
const CODEX_MODEL = ["gpt-6.2-sol", "gpt-6-luna"].includes(selectedModel) ? selectedModel : selectModel(task.modelSlot);
if (!process.env.CODEX_API_KEY || !CODEX_BASE_URL || !CODEX_MODEL) throw new Error("CODEX_API_KEY, CODEX_BASE_URL and CODEX_MODEL must come from the Kubernetes Secret.");
const home = mkdtempSync("/tmp/codex-home-");
const wavePatch = /^enterprise-wave-\d+-patch-\d+(?:-(?:compile-only|file-scoped))?$/.test(task.label);
writeFileSync(`${home}/config.toml`, [`model = ${JSON.stringify(CODEX_MODEL)}`, `model_provider = "tf4_gateway"`,
  ...(wavePatch ? ["tool_output_token_limit = 3000"] : []), "", "[model_providers.tf4_gateway]",
  `name = "TF4 Responses gateway"`, `base_url = ${JSON.stringify(CODEX_BASE_URL)}`, `env_key = "CODEX_API_KEY"`, `wire_api = "responses"`, "supports_websockets = false", ""].join("\n"));
const budget = rawTokenBudget() || task.budgets?.perTurnRawTokens || 0;
const uncachedBudget = task.budgets?.perTurnUncachedTokens || 0;
const stepLimit = codexStepLimit(task.label);
const lines = [];
let stop;
const readTelemetry = () => codexTelemetry(globSync(`${home}/sessions/**/rollout-*.jsonl`).flatMap(file =>
  readFileSync(file, "utf8").split("\n")));
function measuredUsage(telemetry) {
  const streamed = usageFromEvents(lines);
  const recorded = { input: 0, cached: 0, output: 0 };
  for (const event of telemetry) if (event.kind === "request") {
    recorded.input += event.input;
    recorded.cached += event.cached;
    recorded.output += event.output;
  }
  return recorded.input + recorded.output >= streamed.input + streamed.output ? recorded : streamed;
}
// The container is the sandbox: codex's own landlock/bwrap sandbox cannot start unprivileged inside a pod.
const child = spawn("codex", ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "-C", dirs.workspace, "--skip-git-repo-check", "-o", `${dirs.output}/last-message.txt`, "-m", CODEX_MODEL, "-"],
  { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, CODEX_HOME: home, NO_COLOR: "1" } });
let buffer = "", stderr = "";
function checkLimits(telemetry) {
  const usage = measuredUsage(telemetry);
  const requests = telemetry.filter(event => event.kind === "request").length;
  if (budget && usage.input + usage.output > budget) return `raw token budget ${budget} exceeded`;
  if (uncachedBudget && usage.input - usage.cached + usage.output > uncachedBudget)
    return `uncached input + output token budget ${uncachedBudget} exceeded`;
  if (stepLimit && (requests > stepLimit || telemetry.length - requests > stepLimit))
    return `model request or tool-call limit ${stepLimit} exceeded`;
}
function enforce() {
  if (!stop && (stop = checkLimits(readTelemetry()))) child.kill("SIGTERM");
}
const interval = setInterval(enforce, 500);
child.stdout.on("data", chunk => {
  buffer += String(chunk);
  const parts = buffer.split("\n"); buffer = parts.pop() ?? "";
  lines.push(...parts.filter(Boolean));
});
child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-2000); });
child.stdin.end(readPrompt());
const code = await new Promise(resolve => child.on("close", resolve));
clearInterval(interval);
const telemetry = readTelemetry();
const usage = measuredUsage(telemetry);
stop ??= checkLimits(telemetry);
const last = existsSync(`${dirs.output}/last-message.txt`) ? readFileSync(`${dirs.output}/last-message.txt`, "utf8") : "";
const status = stop?.startsWith("model request") ? "step-limit-exceeded" : stop ? "budget-exceeded" : code === 0 ? "completed" : "failed";
writeOutputs({ status, summary: stop ?? (status === "failed" ? stderr.slice(-500) : last.slice(0, 2000)),
  receipt: { runtime: "codex", model: CODEX_MODEL, usage, telemetry, startedAt, finishedAt: new Date().toISOString() } });
process.exit(status === "completed" ? 0 : 1);
