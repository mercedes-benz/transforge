// Implements schema.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { liveNfrPlan } from "../checks/live-nfr-plan.ts";
import { architectureContract } from "./architecture.ts";
import { generationBudgetSettings } from "../engine/generation-budget.ts";
import { projectLaunch } from "../engine/run-options.ts";
import { legacyAuth, sessionReadySelector } from "./legacy-auth.ts";
import { legacyDecisions } from "./legacy-decisions.ts";
import { screenPath } from "./parity-schema.ts";

const path = z.string().min(1).max(500).refine(value => !value.split("/").some(part => part === ".." || part === "."), "no dot segments");
/** Defines project Schema. */
/** Audited per-project override of the minimum screen SSIM; the playbook default applies when absent. */
export const parityThreshold = z.strictObject({ minSsim: z.number().min(0.5).max(1), by: z.string().min(1).max(128), at: z.iso.datetime() });

/** Scaling features a project may switch off; every one defaults to on, subject to the worker's capability variables. */
export const scalingSettings = z.strictObject({
  esb: z.boolean().default(true),
  sliceScheduler: z.enum(["prefix", "dag"]).default("dag"),
  maxParallelSlices: z.int().min(1).max(32).optional(),
  parityShards: z.int().min(1).max(16).default(4),
  batchedRepair: z.boolean().default(true),
  buildCache: z.boolean().default(true),
  contextManifest: z.boolean().default(true),
});
export const turboScaling = scalingSettings.parse({});

export const projectSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  oldApplicationUrl: z.string().url().max(500).optional(),
  launch: projectLaunch.optional(),
  legacyAuth: legacyAuth.optional(),
  sessionForm: z.strictObject({
    path: z.string().regex(/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/).max(200),
    usernameField: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/).default("email"),
    passwordField: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/).default("password"),
  }).refine(form => form.usernameField !== form.passwordField).optional(),
  sessionReadySelector: sessionReadySelector.optional(),
  sessionEntryPath: screenPath.optional(),
  sessionNegativeSelectors: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  sessionProtectedRoutes: z.array(screenPath).min(1).max(100).optional(),
  sessionGetProbe: z.boolean().optional(),
  sessionVisionSelector: z.string().trim().min(1).max(200).optional(),
  navigation: z.enum(["get", "click"]).optional(),
  crawlClicks: z.array(z.discriminatedUnion("method", [
    z.strictObject({ path: screenPath, method: z.literal("GET"), selector: z.string().trim().min(1).max(200) }),
    z.strictObject({ path: screenPath, method: z.literal("POST"), selector: z.string().trim().min(1).max(200),
      fields: z.record(z.string().min(1).max(100), z.string().max(200).nullable()) }),
  ])).max(400).optional(),
  parityReadOnlyPaths: z.array(screenPath).min(1).max(400).optional(),
  sourceOnly: z.strictObject({
    scheduleNfr: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/),
    databaseNfr: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/),
    generationBudget: generationBudgetSettings.optional(),
  }).optional(),
  legacyInventory: z.strictObject({
    errorCodePrefix: z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/),
    errorCodeDigits: z.number().int().min(1).max(8),
    fileExchangeDirectories: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)).max(40).default([]),
  }).optional(),
  legacyDecisions: legacyDecisions.optional(),
  architecture: architectureContract.optional(),
  liveNfr: liveNfrPlan.optional(),
  source: z.strictObject({
    repo: z.string().min(1), commit: z.string().regex(/^[a-f0-9]{40}$/),
    bundleSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }),
  target: z.strictObject({ repo: z.string().min(1), branch: z.string().min(1).default("main") }),
  salvage: z.strictObject({ sources: z.record(z.string(), z.array(path).min(1).max(200)) }),
  scaling: scalingSettings.optional(),
  assetPolicy: z.enum(["original-recreation", "decoded-original"]).optional(),
  assetPolicyApproval: z.strictObject({ by: z.string().min(1), reason: z.string().min(1).max(500), at: z.string().optional() }).optional(),
  parityThreshold: parityThreshold.optional(),
}).refine(project => !project.legacyAuth || Boolean(project.oldApplicationUrl && project.sessionReadySelector &&
  (!project.launch || project.launch.operator.authMode === "interactive-novnc")), "Browser authentication requires a legacy URL and session-ready selector.")
  .refine(project => {
    if (project.legacyAuth?.type !== "form") return true;
    const url = URL.parse(project.oldApplicationUrl ?? "");
    return Boolean(project.sessionForm && project.sessionGetProbe !== false && url?.protocol === "https:" &&
      !url.username && !url.password && !url.hash && project.parityReadOnlyPaths?.includes(url.pathname + url.search));
  }, "Form authentication requires HTTPS, a reviewed protected baseline path, a login form path and a protected GET probe.");
/** Describes project. */
export type Project = z.infer<typeof projectSchema>;

/** Load Project. */
export async function loadProject(file: string): Promise<Project> {
  return projectSchema.parse(parse(await readFile(file, "utf8"), { maxAliasCount: 0 }));
}
