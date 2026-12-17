// Implements legacy decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { fossMapping } from "./foss-mapping.ts";
import { moduleScope } from "./module-scope.ts";

const file = z.string().max(500)
  .refine(value => !/[\\:\p{C}]/u.test(value) && value.split("/").every(part => part && part !== "." && part !== ".."));
const reason = z.string().trim().min(1).max(240);
const library = z.string().trim().min(1).max(500).regex(/^[\w@+.*/-]+$/u);
const identifier = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const unique = <T>(items: T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
const sanitizedExport = z.strictObject({ path: file, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional();
const assumption = z.strictObject({ mode: z.literal("assumed"), rule: z.string().min(1).max(500) }).optional();
export const fileTrackAssignments = z.array(z.strictObject({ path: file, track: identifier })).max(5000)
  .refine(items => unique(items, item => item.path));

/** Defines legacy Decisions. */
export const legacyDecisions = z.strictObject({
  exclusions: z.array(z.strictObject({ path: file, reason, assumption })).max(5000)
    .refine(items => unique(items, item => item.path)),
  fileTrackAssignments: fileTrackAssignments.optional(),
  moduleScope: moduleScope.optional(),
  libraries: z.array(z.strictObject({ id: library, reason, assumption, disposition: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.enum(["keep", "drop", "out-of-scope"]) }),
    z.strictObject({ mode: z.literal("replace-with"), replacement: library }),
  ]) })).max(5000).refine(items => unique(items, item => item.id)),
  fossMapping: fossMapping.optional(),
  schedule: z.strictObject({ path: file, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  database: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("not-configured") }),
    z.strictObject({ mode: z.literal("seed"), path: file, sanitizedExport }),
    z.strictObject({ mode: z.literal("secret-ref"), name: identifier, sanitizedExport }),
  ]),
});
/** Describes legacy Decisions. */
export type LegacyDecisions = z.infer<typeof legacyDecisions>;
