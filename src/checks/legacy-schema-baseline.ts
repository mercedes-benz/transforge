// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { readSeedSnapshot, validateSeedCoverage } from "./legacy-seed-export.ts";
import { torqueSchemaMatches, type legacyTorqueSchema } from "./legacy-torque-schema.ts";

type StaticSchema = Awaited<ReturnType<typeof legacyTorqueSchema>> & { migrationFiles?: string[] };
export const reconciledSchemaFile = "inventory/schema-structure-reconciled.json";

export async function readLegacyDatabaseBaseline(root: string, reference: { path: string; sha256: string }, schema: StaticSchema) {
  const snapshot = await readSeedSnapshot(root, reference);
  if (snapshot.version === 1) return { schema, expectedSeed: validateSeedCoverage(snapshot, schema.sourceCommit, schema.tables) };
  const migrations = schema.migrationFiles?.map(file => posix.basename(file, ".php")).sort();
  if (!migrations?.length || JSON.stringify(migrations) !== JSON.stringify([...new Set(snapshot.appliedMigrations)].sort()) ||
      snapshot.appliedMigrations.length !== migrations.length)
    throw new Error("Baseline must match every frozen migration exactly once.");
  if (!schema.unresolved.length) {
    if (!torqueSchemaMatches(schema, snapshot.schema)) throw new Error("Baseline conflicts with the complete static schema.");
    return { schema, expectedSeed: validateSeedCoverage(snapshot, schema.sourceCommit, schema.tables) };
  }
  const source = { path: reconciledSchemaFile, line: 1 };
  const names = new Map<string, Set<string>>();
  const tables = snapshot.schema.map(table => {
    const name = table.name.toUpperCase();
    const columns = table.columns.map(column => ({ name: column.name.toUpperCase(), type: column.type, primary: column.primary,
      ...(column.foreign && { foreign: { table: column.foreign.table.toUpperCase(), column: column.foreign.column.toUpperCase() } }),
      source })).sort((a, b) => a.name.localeCompare(b.name));
    const columnNames = new Set(columns.map(column => column.name));
    if (names.has(name) || columnNames.size !== columns.length) throw new Error("Baseline has duplicate schema identifiers.");
    names.set(name, columnNames);
    return { name, columns, source };
  }).sort((a, b) => a.name.localeCompare(b.name));
  for (const { columns } of tables) for (const { foreign } of columns) {
    if (foreign && !names.get(foreign.table)?.has(foreign.column)) throw new Error("Baseline has an unresolved foreign key.");
  }
  const expectedSeed = validateSeedCoverage(snapshot, schema.sourceCommit, tables);
  const { sha256: staticSha256, unresolved: staticUnresolved, ...staticStructure } = schema;
  const payload = { ...staticStructure, tables, unresolved: [],
    baseline: { export: reference, staticSha256, staticUnresolved, appliedMigrations: migrations } };
  return { schema: { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") }, expectedSeed };
}
