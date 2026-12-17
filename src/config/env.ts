// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import process from "node:process";
import { z } from "zod";

const brandingUrl = z.string().max(500).refine(value => {
  if (/^\/assets\/[a-zA-Z0-9_-]+\.(?:svg|png|webp|css)$/.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
});

export function consoleBranding(env: NodeJS.ProcessEnv) {
  return {
    name: z.string().trim().min(1).max(70).default("TransForge").parse(env.TF4_BRAND_NAME || undefined),
    logoUrl: brandingUrl.optional().parse(env.TF4_BRAND_LOGO_URL || undefined),
    themeCssUrl: brandingUrl.optional().parse(env.TF4_THEME_CSS_URL || undefined),
  };
}

const bounded = (maximum: number, minimum = 1) => z.int().min(minimum).max(maximum).default(maximum);
const limits = z.strictObject({
  promptBytes: bounded(2_000_000), fileBytes: bounded(256_000_000), codeBytes: bounded(2_000_000_000),
  files: bounded(100_000), providerBytes: bounded(16 * 1024 * 1024),
  turnTokens: bounded(10_000_000), runTokens: bounded(150_000_000),
  dbConnectMs: bounded(5_000), dbStatementMs: bounded(30_000), dbPool: bounded(10), turnSeconds: bounded(7200, 30),
  salvageRetries: bounded(2, 0), mavenRetries: bounded(2, 0), conversionIterations: bounded(10),
  providerRetries: bounded(3, 0),
  maxParallelAgentRuns: z.int().min(1).max(32).default(1),
  domainContextTokens: bounded(1_000_000, 24_000),
});
const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/);
const defaultModels = { primary: "gpt-6.2-sol", secondary: "gpt-6-luna" };
const runtime = z.enum(["codex", "fake", "claude-code", "devin", "embedding", "signin-vision",
  "legacy-browser", "controller-browser", "validator-browser"]);
const policy = z.strictObject({
  limits: limits.prefault({}),
  models: z.strictObject({ primary: model, secondary: model }).default(defaultModels),
  runtimes: z.array(runtime).min(1).default(runtime.options),
});

export function executionPolicy(raw = process.env.TF4_EXECUTION_POLICY) {
  const result = policy.safeParse(raw === undefined ? {} : JSON.parse(raw));
  if (!result.success) {
    const fields = new Set(result.error.issues.map(issue => issue.path[0]));
    if (fields.has("limits")) throw new Error("Execution limits must be within security ceilings.");
    if (fields.has("models")) throw new Error("Invalid model selection policy.");
    if (fields.has("runtimes")) throw new Error("Invalid runtime selection policy.");
    throw new Error("Invalid execution policy.");
  }
  return { ...result.data, runtimes: [...new Set<string>(result.data.runtimes)] };
}

const provider = z.enum(["gateway", "azure-openai"]).default("gateway");
export function modelProvider(value?: string) {
  const result = provider.safeParse(value);
  if (!result.success) throw new Error("Unknown TF4 model provider.");
  return result.data;
}

export const azureOpenAiEndpoint = z.string().regex(/^https:\/\/[a-z0-9][a-z0-9-]*\.(?:openai|services\.ai)\.azure\.com$/);
