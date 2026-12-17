// Implements legacy seed export.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { observedSchema } from "./legacy-torque-schema.ts";

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const identifier = z.string().regex(/^[A-Za-z_][\w.]{0,127}$/);
const seedData = {
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
  tables: z.array(z.strictObject({ table: identifier, rows: z.array(z.record(identifier,
    z.union([z.string(), z.number().refine(Number.isSafeInteger), z.boolean(), z.null()]))).max(100_000) })).min(1).max(10_000),
};
const snapshot = z.discriminatedUnion("version", [
  z.strictObject({ version: z.literal(1), ...seedData }),
  z.strictObject({ version: z.literal(2), ...seedData, schema: observedSchema,
    appliedMigrations: z.array(z.string().regex(/^[A-Za-z0-9_][\w.-]{0,239}$/)).min(1).max(10_000) }),
]);
/** Describes seed Summary. */
export type SeedSummary = { table: string; rows: number; checksum: string };

/** Summarize Seed Rows. */
export function summarizeSeedRows(table: string, rows: z.infer<typeof snapshot>["tables"][number]["rows"]): SeedSummary {
  const values = rows.map(row => JSON.stringify(Object.entries(row)
    .map(([column, value]) => [column.toUpperCase(), value])
    .sort(([a], [b]) => String(a).localeCompare(String(b))))).sort();
  return { table, rows: rows.length, checksum: sha256(JSON.stringify(values)) };
}

export async function readSeedSnapshot(root: string, reference: { path: string; sha256: string }) {
  const base = await realpath(root);
  const file = path.resolve(base, reference.path);
  if (path.isAbsolute(reference.path) || !file.startsWith(base + path.sep) || await realpath(file) !== file)
    throw new Error("Invalid seed export location.");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 64_000_000) throw new Error("Unsupported seed export file.");
  const bytes = await readFile(file);
  if (sha256(bytes) !== reference.sha256) throw new Error("Seed export digest does not match.");
  return snapshot.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}

export function validateSeedCoverage(exportData: z.infer<typeof snapshot>, sourceCommit: string,
  tables: readonly { name: string; columns: readonly { name: string }[] }[]) {
  if (exportData.sourceCommit !== sourceCommit || exportData.tables.length !== tables.length || !tables.length)
    throw new Error("Seed export must cover the exact legacy schema.");
  const expected = new Map(tables.map(table => [table.name, table.columns.map(column => column.name).sort().join("\0")]));
  return exportData.tables.map(({ table, rows }) => {
    const name = table.toUpperCase();
    const columns = expected.get(name);
    if (!columns || rows.some(row => Object.keys(row).map(key => key.toUpperCase()).sort().join("\0") !== columns))
      throw new Error("Seed export is missing a table or column or contains a duplicate.");
    expected.delete(name);
    return summarizeSeedRows(name, rows);
  }).sort((a, b) => a.table.localeCompare(b.table));
}

/** Read Seed Export. */
export async function readSeedExport(root: string, reference: { path: string; sha256: string }, sourceCommit: string,
  tables: readonly { name: string; columns: readonly { name: string }[] }[]) {
  return validateSeedCoverage(await readSeedSnapshot(root, reference), sourceCommit, tables);
}
