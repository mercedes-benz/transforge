// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { graphSchema, projectSchemaGraph } from "../graph-domain-builder/index.ts";
import { analyzeLiquibaseChanges } from "./index.ts";

const text = z.string().max(1024);
const relative = text.refine(file => !!file && !file.startsWith("/") && !file.includes("\\") &&
  !file.split("/").some(part => !part || part === "." || part === ".."));
export const schemaAnalysis = z.strictObject({
  version: z.literal(1), parser: z.literal("liquibase-xml"),
  files: z.array(z.strictObject({ file: relative, sha256: z.string().regex(/^[0-9a-f]{64}$/) })).min(1).max(200),
  graph: graphSchema,
  links: z.array(z.strictObject({ kind: z.literal("foreign-key"), from: text, to: text,
    provenance: z.strictObject({ file: relative, change: text, author: text }) })).max(25_000),
  unsupported: z.array(z.strictObject({ file: relative, change: text.nullable(), operation: text, reason: text })).max(50_000),
}).superRefine((report, ctx) => {
  const files = new Set(report.files.map(file => file.file));
  if (files.size !== report.files.length || report.links.length !== report.graph.links.length ||
      report.links.some((link, i) => !files.has(link.provenance.file) || link.from !== report.graph.links[i]?.from ||
        link.to !== report.graph.links[i]?.to || report.graph.links[i]?.label !== "foreign key") ||
      report.unsupported.some(item => !files.has(item.file)))
    ctx.addIssue({ code: "custom", message: "Inconsistent schema analysis provenance." });
});
export type SchemaAnalysis = z.infer<typeof schemaAnalysis>;
export interface SourceSchemaAnalyzer {
  analyze(root: string, entry: string): Promise<SchemaAnalysis>;
}

async function analyzeLiquibase(root: string, entry: string) {
  const { changes, files, unsupported } = await analyzeLiquibaseChanges(root, entry);
  const { graph, keys, unresolved } = projectSchemaGraph(changes);
  return schemaAnalysis.parse({
    version: 1, parser: "liquibase-xml", files, graph,
    links: keys.map(({ from, to, evidence }) => ({ kind: "foreign-key", from, to,
      provenance: { file: evidence.file, change: evidence.id, author: evidence.author } })),
    unsupported: [...unsupported, ...unresolved.map(item => ({
      file: item.file, change: item.id, operation: item.op, reason: "unresolved-schema-reference",
    }))],
  });
}

export const liquibaseAnalyzer: SourceSchemaAnalyzer = { analyze: analyzeLiquibase };
