// Derives the legacy relational structure from the SQL DDL scripts of a Spring checkout.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { sqlDialectFiles } from "../../modules/legacy-inventory/spring-sql.ts";
import { readLegacyText } from "./legacy-sql.ts";

type Source = { path: string; line: number };
type Column = { name: string; type: string; primary: boolean; foreign?: { table: string; column: string }; source: Source };
type Table = { name: string; source: Source; columns: Column[] };
const families: Record<string, string> = {
  integer: "int int2 int4 int8 integer smallint bigint tinyint mediumint serial smallserial bigserial",
  text: "text varchar char character nchar nvarchar varying uuid json jsonb citext clob mediumtext longtext tinytext enum",
  decimal: "decimal numeric real double float float4 float8 money",
  temporal: "date time timestamp timestamptz timetz datetime year interval",
  boolean: "boolean bool bit",
  binary: "bytea blob binary varbinary longblob mediumblob tinyblob",
};
const familyOf = new Map(Object.entries(families).flatMap(([family, names]) => names.split(" ").map(name => [name, family] as const)));
const clean = (value: string) => value.replace(/["`[\]]/g, "").split(".").at(-1)!.toUpperCase();

function split(text: string, separator: string) {
  const parts: { text: string; at: number }[] = [];
  let depth = 0, last = 0, quote = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote) { if (char === quote) quote = ""; continue; }
    if (char === "'" || char === '"' || char === "`") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === separator && depth === 0) { parts.push({ text: text.slice(last, index), at: last }); last = index + 1; }
  }
  parts.push({ text: text.slice(last), at: last });
  return parts.filter(part => part.text.trim());
}
const names = (list: string) => list.split(",").map(item => clean(item.trim())).filter(Boolean);
const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** Returns the relational structure declared by SQL schema scripts, with unresolved findings. */
export async function legacySqlSchema(root: string, sourceCommit: string, files: readonly string[], expectedTables: readonly string[], dialect = "postgres") {
  const scripts = sqlDialectFiles([...new Set(files)], dialect);
  const tables = new Map<string, Table>();
  const unresolved: (Source & { reason: string })[] = [];
  for (const file of scripts) {
    let text: string;
    try { text = (await readLegacyText(root, file)).replace(/--[^\n]*/g, match => " ".repeat(match.length)).replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " ")); }
    catch { unresolved.push({ path: file, line: 1, reason: "Missing or unsupported SQL schema script." }); continue; }
    for (const statement of split(text, ";")) {
      const start = statement.at;
      const body = statement.text;
      const create = /^\s*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."`[\]]+)\s*\(([\s\S]*)\)\s*[\w\s=',]*$/i.exec(body);
      const alter = /^\s*ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?([\w."`[\]]+)\s+ADD\s+(?:CONSTRAINT\s+\w+\s+)?(PRIMARY\s+KEY|FOREIGN\s+KEY)\s*\(([^)]*)\)\s*(?:REFERENCES\s+([\w."`[\]]+)\s*\(([^)]*)\))?/i.exec(body);
      const line = lineOf(text, start + body.search(/\S|$/));
      const source = { path: file, line };
      if (create) {
        const table: Table = { name: clean(create[1]!), source, columns: [] };
        if (tables.has(table.name)) { unresolved.push({ ...source, reason: "Duplicate SQL table definition." }); continue; }
        const constraints: string[] = [];
        for (const item of split(create[2]!, ",")) {
          const definition = item.text.trim();
          if (/^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|INDEX|KEY|EXCLUDE|LIKE)\b/i.test(definition)) { constraints.push(definition); continue; }
          const column = /^("[^"]+"|`[^`]+`|\w+)\s+([A-Za-z_][\w]*(?:\s+(?:varying|precision|with(?:out)?\s+time\s+zone))?)([\s\S]*)$/i.exec(definition);
          const type = column && familyOf.get(column[2]!.split(/\s+/)[0]!.toLowerCase());
          const columnLine = lineOf(text, start + body.indexOf(definition));
          if (!column || !type) { unresolved.push({ path: file, line: columnLine, reason: "SQL column type cannot be determined." }); continue; }
          const rest = column[3]!;
          const reference = /\bREFERENCES\s+([\w."`[\]]+)\s*(?:\(([^)]*)\))?/i.exec(rest);
          const name = clean(column[1]!);
          if (table.columns.some(existing => existing.name === name)) { unresolved.push({ path: file, line: columnLine, reason: "Duplicate SQL column." }); continue; }
          table.columns.push({ name, type, primary: /\bPRIMARY\s+KEY\b/i.test(rest),
            ...(reference && { foreign: { table: clean(reference[1]!), column: reference[2] ? clean(reference[2]) : "" } }), source: { path: file, line: columnLine } });
        }
        for (const constraint of constraints) {
          const primary = /PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(constraint);
          if (primary) for (const name of names(primary[1]!)) { const column = table.columns.find(item => item.name === name); if (column) column.primary = true; }
          const foreign = /FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([\w."`[\]]+)\s*(?:\(([^)]*)\))?/i.exec(constraint);
          if (foreign) names(foreign[1]!).forEach((name, index) => {
            const column = table.columns.find(item => item.name === name);
            if (column) column.foreign = { table: clean(foreign[2]!), column: foreign[3] ? names(foreign[3])[index] ?? "" : "" };
          });
        }
        tables.set(table.name, table);
      } else if (alter) {
        const table = tables.get(clean(alter[1]!));
        if (!table) { unresolved.push({ ...source, reason: "SQL constraint names an unknown table." }); continue; }
        names(alter[3]!).forEach((name, index) => {
          const column = table.columns.find(item => item.name === name);
          if (!column) return;
          if (/^PRIMARY/i.test(alter[2]!)) column.primary = true;
          else if (alter[4]) column.foreign = { table: clean(alter[4]), column: alter[5] ? names(alter[5])[index] ?? "" : "" };
        });
      } else if (/^\s*(?:CREATE\s+(?:UNIQUE\s+)?INDEX|INSERT|COMMENT|SET|SELECT|BEGIN|COMMIT)\b/i.test(body) || !body.trim()) continue;
      else unresolved.push({ ...source, reason: "Unsupported SQL schema statement." });
    }
  }
  for (const table of tables.values()) for (const column of table.columns) if (column.foreign) {
    const target = tables.get(column.foreign.table);
    if (!column.foreign.column) column.foreign.column = target?.columns.find(item => item.primary)?.name ?? "";
    if (!target?.columns.some(item => item.name === column.foreign!.column)) unresolved.push({ ...column.source, reason: "Referenced SQL column is missing." });
  }
  for (const name of new Set(expectedTables.map(table => table.toUpperCase()))) if (!tables.has(name))
    unresolved.push({ path: "", line: 1, reason: `No SQL schema for ${name}.` });
  for (const table of tables.values()) if (!table.columns.length) unresolved.push({ ...table.source, reason: "No SQL columns were established." });
  const payload = { version: 1, sourceCommit, tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sql: [], unresolved, migrationFiles: scripts };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
