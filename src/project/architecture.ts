// Implements architecture.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

const dependency = z.union([z.string().regex(/^[\w.@/-]{1,160}$/), z.string().max(240).regex(/^[\w.-]+:[\w.-]+:[\w.-]+$/)]);
const javaImport = z.string().regex(/^(?:[a-zA-Z_$][\w$]*\.)+[a-zA-Z_$][\w$]*$/).max(160);
const configKey = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/).max(120);
const requirement = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  rationale: z.string().trim().min(1).max(500),
  dependencies: z.array(dependency).max(30).default([]),
  javaImports: z.array(javaImport).max(30).default([]),
  configKeys: z.array(configKey).max(30).default([]),
}).refine(row => row.dependencies.length + row.javaImports.length + row.configKeys.length > 0,
  "An architecture requirement must name at least one measurable constraint.");

/** Defines architecture Contract. */
export const architectureContract = z.strictObject({
  forbiddenLibraries: z.array(dependency).max(100).default([]),
  forbiddenJavaImports: z.array(javaImport).max(100).default([]),
  requirements: z.array(requirement).min(1).max(40).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
});
/** Describes architecture Contract. */
export type ArchitectureContract = z.infer<typeof architectureContract>;
