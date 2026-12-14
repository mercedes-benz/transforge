// Implements codex.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync, spawn } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { clearInterval, setInterval } from "node:timers";
import { TextDecoder } from "node:util";
import { dirs, rawTokenBudget, readPrompt, readTask, selectModel, usageFromEvents, writeOutputs } from "./contract.mjs";
import { enforceContextManifest } from "./context-manifest.mjs";
import { codexStepLimit, codexTelemetry } from "./codex-telemetry.mjs";
import { azureResponses } from "./azure-responses.mjs";
import { azureOpenAiToken } from "./azure-token.mjs";
import { executionPolicy } from "../../src/config/env.ts";

enforceContextManifest("codex", { model: () => { try { const turn = readTask(); return turn.models?.[turn.modelSlot ?? "primary"] ?? process.env.CODEX_MODEL; } catch { return process.env.CODEX_MODEL; } } });
const startedAt = new Date().toISOString();
const task = readTask();
const { CODEX_BASE_URL, CODEX_RESPONSES_BASE_URL, CODEX_API_VERSION, CODEX_TOOL_MODE } = process.env;
const azure = task.azureOpenAi;
const policy = executionPolicy(task.executionPolicy && JSON.stringify(task.executionPolicy));
let baseUrl = CODEX_RESPONSES_BASE_URL || CODEX_BASE_URL;
const selectedModel = task.models?.[task.modelSlot ?? "primary"];
const CODEX_MODEL = selectedModel ?? (azure ? policy.models[task.modelSlot === "secondary" ? "secondary" : "primary"] : selectModel(task.modelSlot));
if (task.executionPolicy && !Object.values(policy.models).includes(CODEX_MODEL)) throw new Error("Codex model rejected by execution policy.");
const prompt = readPrompt();
if (Buffer.byteLength(prompt) > policy.limits.promptBytes) throw new Error("Codex prompt exceeds execution policy.");
const budget = rawTokenBudget() || task.budgets?.perTurnRawTokens || 0;
const uncachedBudget = task.budgets?.perTurnUncachedTokens || 0;
if ([budget, uncachedBudget].some(value => !Number.isSafeInteger(value) || value < 0 || value > policy.limits.turnTokens))
  throw new Error("Codex token budget exceeds execution policy.");
if (!CODEX_MODEL || (!azure && (!process.env.CODEX_API_KEY || !baseUrl))) throw new Error("Missing Codex model or provider configuration.");
if (!azure && CODEX_API_VERSION !== undefined && !/^\d{4}-\d{2}-\d{2}(?:-preview)?(?![\s\S])/.test(CODEX_API_VERSION))
  throw new Error("CODEX_API_VERSION must use YYYY-MM-DD or YYYY-MM-DD-preview.");
if (CODEX_TOOL_MODE !== undefined && CODEX_TOOL_MODE !== "function-only")
  throw new Error("CODEX_TOOL_MODE must be function-only or unset.");
const home = mkdtempSync("/tmp/codex-home-");
const skillMount = "/workspace/.codex/skills";
if (existsSync(skillMount)) symlinkSync(skillMount, `${home}/skills`, "dir");
const catalogPath = `${home}/models.json`;
if (CODEX_TOOL_MODE === "function-only") {
  const catalog = JSON.parse(execFileSync("codex", ["debug", "models", "--bundled"],
    { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
  const model = catalog.models?.find(entry => entry.slug === CODEX_MODEL);
  if (!model) throw new Error("Function-only Codex tools require a model in the bundled catalog.");
  // A model's tool_mode takes precedence over feature flags in Codex.
  model.tool_mode = "direct";
  model.apply_patch_tool_type = null;
  writeFileSync(catalogPath, JSON.stringify(catalog));
}
const wavePatch = /^enterprise-wave-\d+-patch-\d+(?:-(?:compile-only|file-scoped))?$/.test(task.label);
const proxy = azure && await azureResponses({ endpoint: azure.endpoint, deployment: azure.deployment,
  token: azureOpenAiToken(), model: CODEX_MODEL, policy });
if (proxy) baseUrl = proxy.baseUrl;
writeFileSync(`${home}/config.toml`, [`model = ${JSON.stringify(CODEX_MODEL)}`, `model_provider = "tf4_gateway"`,
  ...(CODEX_TOOL_MODE === "function-only" ? [`model_catalog_json = ${JSON.stringify(catalogPath)}`] : []),
  ...(wavePatch ? ["tool_output_token_limit = 3000"] : []), "", "[model_providers.tf4_gateway]",
  `name = "TF4 Responses gateway"`, `base_url = ${JSON.stringify(baseUrl)}`,
  ...(!azure ? ['env_key = "CODEX_API_KEY"'] : []), 'wire_api = "responses"', "supports_websockets = false",
  ...(azure || CODEX_API_VERSION === undefined ? [] : [`query_params = { "api-version" = ${JSON.stringify(CODEX_API_VERSION)} }`]), ""].join("\n"));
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
function fatalMessage() {
  let error;
  for (let i = lines.length - 1; i >= 0; i--) {
    let event;
    try { event = JSON.parse(lines[i]); } catch { continue; }
    const message = event?.type === "turn.failed" ? event.error?.message : event?.message;
    if (typeof message !== "string" || !message.trim()) continue;
    if (event.type === "turn.failed") return message;
    if (event.type === "error") error ??= message;
  }
  return error;
}
function failedSummary(code, signal, message) {
  const exit = signal ? `Codex terminated by ${signal}` : `Codex exited with code ${code}`;
  const redacted = (process.env.CODEX_API_KEY ? message.replaceAll(process.env.CODEX_API_KEY, "[redacted]") : message)
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s<>]+/gi, "[redacted URL]")
    .replace(/\b(?:bearer|basic)\s+[a-z0-9+/._~=-]+/gi, "[redacted authorization]")
    .replace(/\b(?:[\w-]*[_-])?(?:api[ _-]?key|token|secret|password|authorization)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, "[redacted credential]")
    .replace(/\b(?:sk-[\w-]+|gh[pousr]_[\w]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, "[redacted]")
    .replace(/\p{Cc}+/gu, " ").trim();
  return new TextDecoder().decode(Buffer.from(redacted ? `${exit}: ${redacted}` : exit).subarray(0, 2048), { stream: true });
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
child.stdout.setEncoding("utf8").on("data", chunk => {
  buffer += chunk;
  const parts = buffer.split("\n"); buffer = parts.pop() ?? "";
  lines.push(...parts.filter(Boolean));
});
child.stderr.setEncoding("utf8").on("data", chunk => {
  if (stderr !== undefined) stderr = stderr.length + chunk.length <= 8192 ? stderr + chunk : undefined;
});
child.stdin.end(prompt);
const [code, signal] = await new Promise(resolve => child.on("close", (code, signal) => resolve([code, signal])));
proxy?.close();
clearInterval(interval);
if (buffer) lines.push(buffer);
const telemetry = readTelemetry();
const usage = measuredUsage(telemetry);
stop ??= checkLimits(telemetry);
const last = existsSync(`${dirs.output}/last-message.txt`) ? readFileSync(`${dirs.output}/last-message.txt`, "utf8") : "";
const status = stop?.startsWith("model request") ? "step-limit-exceeded" : stop ? "budget-exceeded" : code === 0 ? "completed" : "failed";
writeOutputs({ status, summary: stop ?? (status === "failed" ? failedSummary(code, signal, fatalMessage() ?? stderr ?? "") : last.slice(0, 2000)),
  receipt: { runtime: "codex", model: CODEX_MODEL, usage, telemetry, startedAt, finishedAt: new Date().toISOString() } });
process.exit(status === "completed" ? 0 : 1);
