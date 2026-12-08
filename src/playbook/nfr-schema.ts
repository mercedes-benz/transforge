// Implements nfr schema.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const spec = z.string().trim().min(1).max(2000);
/** Defines nfr Mode. */
export const nfrMode = z.enum(["provide", "twin-mock", "assume"]);
/** Defines nfr Verifier. */
export const nfrVerifier = z.enum(["shift-jis-adapter", "role-matrix"]);
/** Defines nfr Schema. */
export const nfrSchema = z.array(z.strictObject({
  id,
  category: z.enum(["Roles & UI", "Interfaces", "Files & Reports", "Data & Migration", "Batch & Calendar", "Notifications", "Cloud/Runtime"]),
  label: z.string().trim().min(1).max(180),
  defaultMode: nfrMode,
  defaultSpec: spec.optional(),
  twinModule: id.optional(),
  assumedTwinModule: id.optional(),
  verifier: nfrVerifier.optional(),
  card: z.strictObject({
    icon: z.enum(["storage", "transfer", "mail", "identity", "report", "clock", "database", "inventory"]),
    title: z.string().trim().min(1).max(80),
    subtitle: z.string().trim().min(1).max(180),
    liveLabel: z.string().trim().min(1).max(100),
    mockLabel: z.string().trim().min(1).max(100).optional(),
  }).optional(),
  banLegacyLibs: z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,60}$/)).max(20).default([]),
  required: z.boolean(),
}).refine(row => row.defaultMode !== "assume" || Boolean(row.defaultSpec))
  .refine(row => row.defaultMode !== "twin-mock" || Boolean(row.twinModule)))
  .min(1).max(30).refine(rows => new Set(rows.map(row => row.id)).size === rows.length);

/** Describes nfr Definition. */
export type NfrDefinition = z.infer<typeof nfrSchema>[number];
/** Defines nfr Choice. */
export const nfrChoice = z.discriminatedUnion("mode", [
  z.strictObject({ id, mode: z.literal("provide"), spec }),
  z.strictObject({ id, mode: z.enum(["assume", "twin-mock"]) }),
]);
/** Describes nfr Choice. */
export type NfrChoice = z.infer<typeof nfrChoice>;
