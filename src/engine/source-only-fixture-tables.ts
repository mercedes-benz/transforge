// Implements source only fixture tables.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { legacyJavaWriteSites } from "../checks/legacy-write-sites.ts";
import type { legacyTorqueSchema } from "../checks/legacy-torque-schema.ts";
import { legacySqlSites } from "../checks/legacy-sql.ts";
import { changedPaths, git, writeJson } from "./fsutil.ts";
import type { LegacyTraceabilityContract } from "./legacy-traceability.ts";

const key = (path: string, line: number, column: number) => JSON.stringify([path, line, column]);

type FixtureSchema = Pick<Awaited<ReturnType<typeof legacyTorqueSchema>>, "sourceCommit" | "tables" | "sha256">;

/** Resolve Fixture Tables. */
export async function resolveFixtureTables(sourceDir: string, contract: LegacyTraceabilityContract, schema: FixtureSchema,
  sourceFiles: readonly string[]) {
  if (contract.sourceCommit !== schema.sourceCommit) throw new Error("Fixture table review has inconsistent source commits.");
  const writes = contract.obligations.filter(item => item.kind === "write-site");
  const javaPaths = writes.filter(item => item.source.kind === "jdbc-candidate" || item.source.kind === "peer-call")
    .map(item => item.source.path);
  const java = await legacyJavaWriteSites(sourceDir,
    [...javaPaths, ...sourceFiles.filter(file => /\.java$/i.test(file))]);
  const argumentsByCall = new Map(java.sqlArguments.map(arg => [key(arg.path, arg.line, arg.column), arg]));
  const incomplete = new Set(java.skipped.map(file => file.path));
  const constants = new Map(java.sqlConstants.filter(site => !incomplete.has(site.path)).map(site => {
    const parsed = legacySqlSites(site.sql, site.path, site.line);
    const names = parsed.unresolved.length ? [] : parsed.sites.map(row => row.table);
    return [key(site.path, site.line, site.column), new Set(names)] as const;
  }));
  const receivers = new Map<string, string>(), targets = new Map<string, string>();
  const peerTables = new Map<string, Set<string>>(), parents = new Map<string, Set<string>>();
  for (const ref of java.peerReferences) {
    if (incomplete.has(ref.path)) continue;
    const [name, value] = ref.value.split(":");
    if (!name) continue;
    if (ref.kind === "peer-receiver") receivers.set(key(ref.path, ref.line, ref.column), name);
    else if (ref.kind === "peer-target") targets.set(key(ref.path, ref.line, ref.column), name);
    else if (value) {
      const index = ref.kind === "peer-table" ? peerTables : parents;
      const entries = index.get(name) ?? new Set<string>();
      entries.add(value);
      index.set(name, entries);
    }
  }
  function peerTable(name: string | undefined) {
    const visited = new Set<string>();
    while (name && !visited.has(name)) {
      visited.add(name);
      const names = peerTables.get(name);
      if (names) return names.size === 1 ? [...names][0] : undefined;
      const inherited = parents.get(name);
      name = inherited?.size === 1 ? [...inherited][0] : undefined;
    }
  }
  const sql = new Map<string, Set<string>>();
  for (const { source } of writes) if (source.kind === "sql-write") {
    const location = key(source.path, source.line, source.column);
    const names = sql.get(location) ?? new Set<string>();
    names.add(source.table);
    sql.set(location, names);
  }
  const tables = new Map(schema.tables.map(table => [table.name.toUpperCase(), table.name]));
  const obligations = writes.map(({ id, source }) => {
    const location = key(source.path, source.line, source.column);
    const argument = argumentsByCall.get(location);
    const found = source.kind === "sql-write" ? new Set([source.table]) :
      argument?.status === "literal" && !incomplete.has(source.path) ?
        sql.get(key(source.path, argument.sqlLine, argument.sqlColumn)) : constants.get(location);
    const name = source.kind === "peer-call" ? targets.get(location) ?? peerTable(receivers.get(location)) :
      found?.size === 1 ? [...found][0] : undefined;
    const table = name && tables.get(name.toUpperCase());
    return table ? { id, table } : { id, review: source.kind === "jdbc-candidate" ?
      "No unambiguous literal JDBC write to a frozen Torque table." :
      "No unambiguous frozen Torque table for this write." };
  });
  const payload = { contractSha256: contract.sha256, schemaSha256: schema.sha256, obligations };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}

/** Record Fixture Tables. */
export async function recordFixtureTables(runDir: string, contract: LegacyTraceabilityContract, schema: FixtureSchema) {
  const source = path.join(runDir, "source");
  if (git(source, ["rev-parse", "HEAD"]) !== contract.sourceCommit || changedPaths(source).length)
    throw new Error("The frozen fixture source checkout changed.");
  const files = git(source, ["ls-files", "-z", "--", ":(icase,glob)**/*.java"]).split("\0").filter(Boolean);
  const receipt = await resolveFixtureTables(source, contract, schema, files);
  await writeJson(path.join(runDir, "inventory", "fixture-table-map.json"), receipt);
  return receipt;
}
