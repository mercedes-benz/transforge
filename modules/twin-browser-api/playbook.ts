// Implements playbook.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { parse } from "yaml";
import { z } from "zod";
import { documentationConfig } from "../doc-runner/index.ts";
import { readPlaybookAsset } from "../playbook-asset-paths.ts";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const relative = z.string().regex(/^\/(?!\/)[^\r\n]*$/);
const pair = <T extends z.ZodType>(value: T) => z.strictObject({ legacy: value, target: value });
const status = z.number().int().min(100).max(599);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
const responseField = id.or(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/));
const workspaceRoot = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);

const generation = z.strictObject({
  scope: z.string().min(1).max(16000),
  outputs: z.array(workspaceRoot).min(1).max(12),
  runtime: z.literal("codex").default("codex"),
  image: z.string().regex(/^[a-z0-9/.-]+:[0-9]+\.[0-9]+\.[0-9]+$/),
  rawTokenBudget: z.number().int().positive(),
  slices: z.record(workspaceRoot, z.string().min(1).max(16000)).optional(),
}).refine(config => !config.slices || (new Set(config.outputs).size === config.outputs.length &&
  Object.keys(config.slices).length === config.outputs.length && config.outputs.every(output => config.slices?.[output])),
"Generation slices must match output roots.");

/** Defines twin Playbook Schema. */
export const twinPlaybookSchema = z.strictObject({
  id, title: z.string(),
  salvage: z.strictObject({
    liquibase: z.string().min(1).optional(),
    job: z.strictObject({
      image: z.string().regex(/^[a-z0-9][a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/),
      command: z.array(z.string().min(1).max(4000)).min(1).max(30),
    }).optional(),
  }).refine(salvage => Boolean(salvage.liquibase || salvage.job), "Configure a schema salvage tool."),
  generation: generation.optional(),
  allowUnavailableLegacyRuntime: z.boolean().optional(),
  presentationArchitecture: z.strictObject({ rawTokenBudget: z.number().int().min(1).max(50000) }).optional(),
  taskPlanning: z.strictObject({ maxIterations: z.number().int().min(1).max(5) }).optional(),
  goldenMaster: z.strictObject({ database: z.array(id).min(1).max(100)
    .refine(checks => new Set(checks).size === checks.length, "Database checks must be unique.") }).optional(),
  gate: z.array(z.strictObject({ id, tool: z.enum(["maven", "npm"]), directory: z.string().min(1) })).min(1),
  endpoints: pair(envName),
  iam: z.strictObject({ issuer: envName, clients: z.record(id, z.strictObject({ clientId: envName, secret: envName })) }),
  attempts: z.number().int().min(1).max(10),
  stagnationWindow: z.number().int().min(2).max(10).optional(),
  api: z.array(z.strictObject({
    id, path: z.union([relative, pair(relative)]), expectedStatus: z.union([status, pair(status)]), compareFields: z.array(responseField).default([]),
    compareArrayCounts: z.array(responseField).default([]),
    method: z.enum(["GET", "POST"]).default("GET"), body: z.json().optional(),
    bodyEnvironment: pair(envName).optional(),
    targetRole: id.optional(), legacyAuthorization: envName.optional(),
  }).refine(item => item.body === undefined || !item.bodyEnvironment, "Configure one request body source.")).min(1),
  browser: z.array(z.strictObject({ id, paths: pair(relative), text: pair(z.string().min(1).max(200)).optional(),
    selector: pair(z.string().min(1).max(200).regex(/^(?![-\s])/)).optional() }).refine(item => Boolean(item.text) !== Boolean(item.selector),
    "Provide either text or a selector.")).default([]),
  visualParity: z.strictObject({
    checkpoints: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)).min(2).max(20)
      .refine(items => new Set(items).size === items.length, "Visual checkpoints must be unique."),
    minimum: z.strictObject({ ssim: z.number().gt(0).max(1), dom: z.number().gt(0).max(1), cssLayout: z.number().gt(0).max(1) }),
  }).optional(),
  documentation: documentationConfig.optional(),
}).refine(value => !value.goldenMaster || (value.browser.length > 0 && value.browser.length <= 100 && value.api.length <= 100 &&
  [value.api, value.browser].every(checks => new Set(checks.map(check => check.id)).size === checks.length)),
"Golden Master requires bounded HTTP and browser coverage with unique IDs.");

/** Load Twin Playbook. */
export async function loadTwinPlaybook(file: string, contents?: string) {
  return twinPlaybookSchema.parse(parse(contents ?? await readPlaybookAsset(file)));
}

export function twinGenerationBudget(config: Pick<z.infer<typeof generation>, "rawTokenBudget" | "outputs" | "slices">,
  presentationBudget = 0, iterations = 1) {
  return iterations * config.rawTokenBudget * (config.slices ? config.outputs.length : 1) + (iterations + 1) * presentationBudget;
}
