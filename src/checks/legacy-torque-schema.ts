// Implements legacy torque schema.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { legacySqlSites, readLegacyText } from "./legacy-sql.ts";

type Citation = { path: string; line: number };
const typeFamily = new Map<string, string>([["String", "text"], ["BigDecimal", "decimal"], ["Integer", "integer"],
  ["Long", "integer"], ["Short", "integer"], ["Date", "temporal"], ["Timestamp", "temporal"], ["Boolean", "boolean"], ["byte[]", "binary"]]);
type Column = { name: string; type: string; primary: boolean; foreign?: { table: string; column: string }; source: Citation };
type Table = { name: string; source: Citation; columns: Column[] };
const javaTokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g;
const java = (text: string) => text.replace(javaTokens, token => token.startsWith("/") ? token.replace(/[^\r\n]/g, " ") : token);
const lineAt = (text: string, index: number) => 1 + text.slice(0, index).split("\n").length;
const literal = '"([A-Za-z_][\\w]*(?:\\.[A-Za-z_][\\w]*)*)"';
const identifier = z.string().regex(/^[A-Za-z_][\w.]{0,127}$/);
/** Defines observed Schema. */
export const observedSchema = z.array(z.strictObject({
  name: identifier,
  columns: z.array(z.strictObject({ name: identifier, type: z.enum(["text", "decimal", "integer", "temporal", "boolean", "binary"]),
    primary: z.boolean(), foreign: z.strictObject({ table: identifier, column: identifier }).optional() })).min(1).max(1600),
})).min(1).max(10_000);

/** Returns torque Schema Matches. */
export function torqueSchemaMatches(contract: Awaited<ReturnType<typeof legacyTorqueSchema>>, input: unknown) {
  const parsed = observedSchema.safeParse(input);
  if (!parsed.success || contract.unresolved.length || !contract.tables.length) return false;
  const stable = (rows: readonly Pick<Table, "name" | "columns">[] | typeof parsed.data) => rows.map(table => [
    table.name.toUpperCase(), table.columns.map(column => [
      column.name.toUpperCase(), column.type, column.primary, column.foreign?.table.toUpperCase(), column.foreign?.column.toUpperCase(),
    ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify(stable(contract.tables)) === JSON.stringify(stable(parsed.data));
}

function readBuilder(text: string, path: string): Table {
  const code = java(text);
  const declarations = [...code.matchAll(new RegExp(`\\.addTable\\(\\s*${literal}\\s*\\)`, "g"))];
  if (declarations.length !== 1) throw new Error("Expected one literal Torque table declaration.");
  const declaration = declarations[0]!;
  const table = declaration[1]!.toUpperCase();
  const columns: Column[] = [];
  const active = new Map<string, Column>();
  const declarationPattern = new RegExp(`\\b(\\w+)\\s*=\\s*new\\s+ColumnMap\\(\\s*${literal}\\s*,\\s*\\w+\\s*\\)`);
  const typePattern = /^(\w+)\.setType\(\s*new\s+(?:[\w.]+\.)?([A-Za-z_][\w]*)\([^()]*\)\s*\)$/;
  const foreignPattern = new RegExp(`^(\\w+)\\.setForeignKey\\(\\s*${literal}\\s*,\\s*${literal}\\s*\\)$`);
  const addPattern = /^\w+\.add(Column|PrimaryKey|ForeignKey|ForeignPrimaryKey)\(\s*(\w+)\s*\)$/;
  for (const segment of code.matchAll(/[^;]+;/g)) {
    const statement = segment[0].slice(0, -1).trim();
    const declared = declarationPattern.exec(statement);
    if (declared) {
      const [variable, qualified] = [declared[1]!, declared[2]!.toUpperCase()];
      const name = qualified.split(".").at(-1)!;
      if (!qualified.startsWith(table + ".") || active.has(variable)) throw new Error("Unresolved Torque column.");
      active.set(variable, { name, type: "", primary: false,
        source: { path, line: lineAt(code, segment.index + segment[0].indexOf(declared[0])) } });
    } else if (/^\w+\.(?:setType|setPrimaryKey|setForeignKey|addColumn|addPrimaryKey|addForeignKey|addForeignPrimaryKey)\s*\(/.test(statement)) {
      const type = typePattern.exec(statement);
      const primary = /^(\w+)\.setPrimaryKey\(\s*(true|false)\s*\)$/.exec(statement);
      const foreign = foreignPattern.exec(statement);
      const add = addPattern.exec(statement);
      const variable = type?.[1] ?? primary?.[1] ?? foreign?.[1] ?? add?.[2];
      const column = variable ? active.get(variable) : undefined;
      if (!column || !variable) throw new Error("Unsupported Torque column operation.");
      if (type) column.type = typeFamily.get(type[2]!) ?? "";
      if (primary) column.primary = primary[2] === "true";
      if (foreign) column.foreign = { table: foreign[2]!.toUpperCase(), column: foreign[3]!.toUpperCase() };
      if (add) {
        column.primary ||= add[1]!.includes("Primary");
        if (!column.type || (add[1]!.includes("Foreign") && !column.foreign) ||
            columns.some(item => item.name === column.name)) throw new Error("Incomplete Torque column.");
        columns.push(column);
        active.delete(variable);
      }
    }
  }
  if (!columns.length || active.size) throw new Error("Incomplete Torque table.");
  return { name: table, source: { path, line: lineAt(code, declaration.index) }, columns };
}

/** Returns legacy Torque Schema. */
export async function legacyTorqueSchema(root: string, sourceCommit: string, files: readonly string[], expectedTables: readonly string[]) {
  const peers = new Map<string, { source: Citation; columns: string[] }>();
  const tables = new Map<string, Table>();
  const unresolved: (Citation & { reason: string })[] = [];
  const sql: ReturnType<typeof legacySqlSites>["sites"] = [];
  for (const path of [...new Set(files)].sort()) {
    try {
      if (/MapBuilder\.java$/i.test(path)) {
        const table = readBuilder(await readLegacyText(root, path), path);
        if (tables.has(table.name)) throw new Error("Duplicate Torque table.");
        tables.set(table.name, table);
      } else if (/(?:^|\/)Base[^/]+Peer\.java$/i.test(path)) {
        const code = java(await readLegacyText(root, path));
        const match = new RegExp(`\\bTABLE_NAME\\s*=\\s*${literal}\\s*;`).exec(code);
        if (!match) continue;
        const table = match[1]!.toUpperCase();
        const columns = [...code.matchAll(/\b[A-Za-z_][\w]*\s*=\s*"([A-Za-z_][\w]*)\.([A-Za-z_][\w]*)"\s*;/g)]
          .filter(item => item[1]!.toUpperCase() === table).map(item => item[2]!.toUpperCase());
        if (peers.has(table)) throw new Error("Duplicate Torque peer.");
        peers.set(table, { source: { path, line: lineAt(code, match.index) }, columns: [...new Set(columns)].sort() });
      } else if (/\.sql$/i.test(path)) {
        const result = legacySqlSites(await readLegacyText(root, path), path);
        sql.push(...result.sites);
        unresolved.push(...result.unresolved.map(cite => ({ ...cite, reason: "Unresolved SQL; schema effects cannot be ruled out." })));
      }
    } catch { unresolved.push({ path, line: 1, reason: "Missing or unsupported schema source." }); }
  }
  const expected = new Set(expectedTables.map(table => table.toUpperCase()));
  for (const [name, peer] of peers) if (!tables.has(name))
    unresolved.push({ ...peer.source, reason: "Torque table map is missing." });
  for (const table of tables.values()) {
    const peer = peers.get(table.name);
    if (!peer || peer.columns.join("\0") !== table.columns.map(col => col.name).sort().join("\0"))
      unresolved.push({ ...table.source, reason: "Torque peer does not corroborate mapped columns." });
    for (const col of table.columns) if (col.foreign && !tables.get(col.foreign.table)?.columns.some(ref => ref.name === col.foreign!.column))
      unresolved.push({ ...col.source, reason: "Referenced Torque column is missing." });
  }
  for (const site of sql) if (!tables.has(site.table))
    unresolved.push({ path: site.path, line: site.line, reason: "SQL references a table without a Torque map." });
  for (const name of expected) if (!tables.has(name))
    unresolved.push({ ...peers.get(name)?.source ?? { path: "", line: 1 }, reason: `No Torque map for ${name}.` });
  const payload = { version: 1, sourceCommit, tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sql, unresolved };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
