// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { laravelMigration, phpMethod, upperIdentifier } from "../../modules/legacy-inventory/laravel-source.ts";
import { phpArgs, phpAt, phpEnd, phpLiteral, phpTokens, type PhpToken } from "../../modules/legacy-inventory/php-source.ts";
import { readLegacyText } from "./legacy-sql.ts";

type Source = { path: string; line: number };
type Column = { name: string; type: string; primary: boolean; foreign?: { table: string; column: string }; source: Source };
type Table = { name: string; source: Source; columns: Column[] };
const families = {
  integer: "id increments tinyIncrements smallIncrements mediumIncrements bigIncrements integer tinyInteger smallInteger mediumInteger bigInteger unsignedInteger unsignedTinyInteger unsignedSmallInteger unsignedMediumInteger unsignedBigInteger foreignId",
  text: "char string tinyText text mediumText longText uuid ulid json jsonb enum set ipAddress macAddress foreignUuid foreignUlid",
  decimal: "decimal float double unsignedDecimal",
  temporal: "date dateTime dateTimeTz time timeTz timestamp timestampTz year",
  boolean: "boolean",
  binary: "binary",
};
const typeOf = new Map(Object.entries(families).flatMap(([family, methods]) => methods.split(" ").map(method => [method, family] as const)));
const modifiers = new Set("nullable default unsigned unique index comment collation first after useCurrent useCurrentOnUpdate virtualAs storedAs generatedAs always invisible onDelete onUpdate cascadeOnDelete cascadeOnUpdate restrictOnDelete nullOnDelete noActionOnDelete".split(" "));
const identifier = (args?: PhpToken[]) => args?.length === 1 ? upperIdentifier(phpLiteral(args[0])) : undefined;
const required = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error("Expected a literal migration identifier.");
  return value;
};

function applyBlueprint(table: Table, closure: PhpToken[], path: string) {
  if (!phpAt(closure, 0, "function", "(")) throw new Error("Expected a literal blueprint callback.");
  const paramsEnd = phpEnd(closure, 1);
  const variable = closure[paramsEnd - 1]?.text;
  if (!variable?.startsWith("$") || !phpAt(closure, paramsEnd + 1, "{") || phpEnd(closure, paramsEnd + 1) !== closure.length - 1)
    throw new Error("Unsupported blueprint callback.");
  const column = (name: string) => required(table.columns.find(item => item.name === name));
  for (let i = paramsEnd + 2; i < closure.length - 1;) {
    const line = closure[i]!.line;
    if (!phpAt(closure, i, variable, "->") || !phpAt(closure, i + 3, "("))
      throw new Error("Expected a direct Blueprint operation.");
    let index = i + 2, next: number | undefined;
    const chain: { name: string; args: PhpToken[][] }[] = [];
    while (phpAt(closure, index + 1, "(")) {
      const end = phpEnd(closure, index + 1);
      if (end < 0) throw new Error("Unclosed Blueprint operation.");
      chain.push({ name: closure[index]!.text, args: phpArgs(closure, index + 1) });
      if (phpAt(closure, end + 1, ";")) { next = end + 2; break; }
      if (!phpAt(closure, end + 1, "->")) throw new Error("Expected a chained Blueprint operation.");
      index = end + 2;
    }
    if (next === undefined) throw new Error("Unterminated Blueprint operation.");
    i = next;
    const [{ name, args }, ...rest] = chain as [typeof chain[number], ...typeof chain];
    const field = identifier(args[0]);
    const calls = new Map(rest.map(call => [call.name, call.args]));
    const stamp = name === "timestamps" || name === "timestampsTz" || name === "nullableTimestamps";
    const type = stamp || name === "softDeletes" || name === "softDeletesTz" ? "temporal" : typeOf.get(name);
    if (rest.some(call => !modifiers.has(call.name) && !["primary", "references", "on", "constrained", "change"].includes(call.name)))
      throw new Error("Unsupported Blueprint modifier.");
    if (type) {
      const primary = name === "id" || /increments$/i.test(name) || calls.has("primary");
      const names = stamp ? ["CREATED_AT", "UPDATED_AT"] : [
        field ?? required(!args.length && (name === "id" || /increments$/i.test(name)) ? "ID" :
          (!args.length && name.startsWith("softDeletes") ? "DELETED_AT" : undefined)),
      ];
      for (const name of names) {
        const previous = table.columns.find(item => item.name === name);
        if (Boolean(previous) !== calls.has("change")) throw new Error("Ambiguous column declaration.");
        const foreignArgs = calls.get("constrained");
        const namedTable = foreignArgs && identifier(foreignArgs[0]);
        const foreign = foreignArgs ? { table: required(namedTable), column: foreignArgs[1] ? required(identifier(foreignArgs[1])) : "ID" } :
          calls.has("references") || calls.has("on") ? { table: required(identifier(calls.get("on")?.[0])),
            column: required(identifier(calls.get("references")?.[0])) } : previous?.foreign;
        const value = { name, type, primary: primary || !!previous?.primary, ...(foreign && { foreign }), source: { path, line } };
        if (previous) Object.assign(previous, value); else table.columns.push(value);
      }
    } else if (name === "primary" && field) {
      column(field).primary = true;
    } else if (name === "foreign" && field) {
      column(field).foreign = { table: required(identifier(calls.get("on")?.[0])), column: required(identifier(calls.get("references")?.[0])) };
    } else if (name === "dropColumn" && field && args.length === 1 && !rest.length) {
      table.columns.splice(table.columns.indexOf(column(field)), 1);
    } else if (name === "renameColumn" && field && args.length === 2 && !rest.length) {
      const next = required(identifier(args[1]));
      if (table.columns.some(item => item.name === next)) throw new Error("Duplicate renamed column.");
      column(field).name = next;
    } else if (!["index", "unique", "fullText", "spatialIndex", "dropIndex", "dropUnique"].includes(name)) {
      throw new Error("Unsupported Blueprint operation.");
    }
  }
}

export async function legacyLaravelSchema(root: string, sourceCommit: string, files: readonly string[], expectedTables: readonly string[]) {
  const tables = new Map<string, Table>();
  const unresolved: (Source & { reason: string })[] = [];
  const migrationFiles = [...new Set(files)].filter(laravelMigration).sort();
  for (const path of migrationFiles) {
    let line = 1;
    try {
      const tokens = required(phpMethod(phpTokens(await readLegacyText(root, path)), "up"));
      for (let i = 0; i < tokens.length;) {
        line = tokens[i]!.line;
        if (!phpAt(tokens, i, "Schema", "::") || !phpAt(tokens, i + 3, "(")) throw new Error("Unsupported migration statement.");
        const operation = tokens[i + 2]!.text;
        const args = phpArgs(tokens, i + 3);
        const end = phpEnd(tokens, i + 3);
        if (end < 0 || !phpAt(tokens, end + 1, ";")) throw new Error("Invalid migration statement.");
        const name = required(identifier(args[0]));
        if (operation === "create" || operation === "table") {
          if (args.length !== 2 || tables.has(name) !== (operation === "table")) throw new Error("Ambiguous table declaration.");
          const table = structuredClone(tables.get(name) ?? { name, source: { path, line }, columns: [] });
          applyBlueprint(table, args[1]!, path);
          tables.set(name, table);
        } else if (["drop", "dropIfExists"].includes(operation) && args.length === 1) tables.delete(name);
        else if (operation === "rename" && args.length === 2) {
          const renamed = required(identifier(args[1]));
          if (tables.has(renamed)) throw new Error("Ambiguous table rename.");
          const table = required(tables.get(name));
          tables.delete(name);
          tables.set(renamed, { ...table, name: renamed });
        } else throw new Error("Unsupported Laravel schema operation.");
        i = end + 2;
      }
    } catch {
      unresolved.push({ path, line, reason: "Missing, dynamic, or unsupported Laravel migration structure." });
    }
  }
  for (const name of expectedTables) if (!tables.has(name.toUpperCase()))
    unresolved.push({ path: "", line: 1, reason: `No final Laravel schema for ${name}.` });
  for (const table of tables.values()) {
    if (!table.columns.length) unresolved.push({ ...table.source, reason: "No Laravel columns were established." });
    for (const col of table.columns) if (col.foreign && !tables.get(col.foreign.table)?.columns.some(ref => ref.name === col.foreign!.column))
      unresolved.push({ ...col.source, reason: "Referenced Laravel column is missing." });
  }
  const payload = { version: 1, sourceCommit, tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sql: [], unresolved, migrationFiles };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
