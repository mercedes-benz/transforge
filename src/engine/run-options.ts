// Implements run options.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { executionPolicy } from "../config/env.ts";

/** Defines models. */
export const { models } = executionPolicy();
const model = z.enum([models.primary, models.secondary]);
export const legacyUnavailableReason = z.string().trim().min(1).max(240).regex(/^\P{Cc}+$/u);
/** Run Modes. */
export const runModes = z.strictObject({
  sameLookAndFeel: z.boolean(), salvageAndDomainGraph: z.boolean(), strictTwinParity: z.boolean(),
  liveReplay: z.boolean().optional(),
  sourceOnly: z.boolean().optional(),
  deferParity: z.boolean().optional(),
  legacyRuntimeUnavailable: legacyUnavailableReason.optional(),
});
/** Defines operator Settings. */
export const operatorSettings = z.strictObject({
  computeProfile: z.enum(["dev-local", "cloud-burst"]),
  authMode: z.enum(["none", "interactive-novnc"]),
  sessionTimeoutPattern: z.string().trim().max(120),
  keepaliveMinutes: z.number().int().min(1).max(60),
  crawlPageLimit: z.number().int().min(1).max(2000).optional(),
  embeddingModel: z.literal("text-embedding-3-large"),
}).refine(value => value.authMode === "none" || Boolean(value.sessionTimeoutPattern),
"Interactive authentication requires a timeout marker.");
/** Defines project Launch. */
export const projectLaunch = z.strictObject({
  playbook: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  agentId: z.literal("codex"), primary: model, secondary: model, modes: runModes,
  operator: operatorSettings,
});
/** Describes project Launch. */
export type ProjectLaunch = z.infer<typeof projectLaunch>;
/** Defines new Run Options. */
export const newRunOptions = z.strictObject({
  agentId: z.literal("codex"), primary: model, secondary: model, modes: runModes,
  oldApplicationUrl: z.string().url().max(500),
  operator: operatorSettings.optional(),
  sourceRepo: z.string().url().max(500).optional(),
  targetRepo: z.string().url().max(500).optional(),
  perTurnRawTokens: z.number().int().min(50_000).max(5_000_000).optional(),
  perRunRawTokens: z.number().int().min(100_000).max(500_000_000).optional(),
  maxConvertIterations: z.number().int().min(1).max(20).optional(),
  maxParallelSlices: z.number().int().min(1).max(32).optional(),
});
export const conversionRunOptions = newRunOptions;
/** Describes new Run Options. */
export type NewRunOptions = z.infer<typeof newRunOptions>;
export const twinRunOptions = newRunOptions.partial({ oldApplicationUrl: true });
export type TwinRunOptions = z.infer<typeof twinRunOptions>;
