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
import { sessionReadySelector, ssoAuth } from "./legacy-auth.ts";
import { legacyDecisions } from "./legacy-decisions.ts";
import { screenPath } from "./parity-schema.ts";

const path = z.string().min(1).max(500).refine(value => !value.split("/").some(part => part === ".." || part === "."), "no dot segments");
/** Defines project Schema. */
export const projectSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  oldApplicationUrl: z.string().url().max(500).optional(),
  launch: projectLaunch.optional(),
  legacyAuth: ssoAuth.optional(),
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
  assetPolicy: z.enum(["original-recreation", "decoded-original"]).optional(),
  assetPolicyApproval: z.strictObject({ by: z.string().min(1), reason: z.string().min(1).max(500), at: z.string().optional() }).optional(),
}).refine(project => !project.legacyAuth || Boolean(project.oldApplicationUrl && project.sessionReadySelector &&
  (!project.launch || project.launch.operator.authMode === "interactive-novnc")), "SSO requires a legacy URL and session-ready selector.");
/** Describes project. */
export type Project = z.infer<typeof projectSchema>;

/** Load Project. */
export async function loadProject(file: string): Promise<Project> {
  return projectSchema.parse(parse(await readFile(file, "utf8"), { maxAliasCount: 0 }));
}
