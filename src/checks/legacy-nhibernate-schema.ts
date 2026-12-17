// Derives the legacy relational structure from NHibernate .hbm.xml mappings.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { xmlElements, type XmlElement } from "../../modules/legacy-inventory/dotnet-xml.ts";
import { readLegacyText } from "./legacy-sql.ts";

type Source = { path: string; line: number };
type Column = { name: string; type: string; primary: boolean; foreign?: { table: string; column: string }; source: Source };
type Table = { name: string; source: Source; columns: Column[] };
const families: Record<string, string> = {
  text: "string ansistring stringclob ansichar char character text",
  integer: "int16 int32 int64 byte sbyte int long short uint16 uint32 uint64",
  decimal: "decimal double single currency float",
  temporal: "datetime date timestamp datetimeoffset time ticks utcdatetime localdatetime utcticks timespan",
  boolean: "boolean yesno truefalse bool",
  binary: "binary binaryblob byte[] blob",
};
const familyOf = new Map(Object.entries(families).flatMap(([family, names]) => names.split(" ").map(name => [name, family] as const)));
const clean = (value: string) => value.replace(/["`[\]]/g, "").replace(/^dbo\./i, "").toUpperCase();
const simple = (value: string) => value.split(",")[0]!.trim().split(".").at(-1)!;
const family = (type?: string) => type ? familyOf.get(simple(type).toLowerCase().replace(/\(.*\)$/, "")) : undefined;
const opaque = new Set(["set", "bag", "list", "map", "idbag", "array", "primitive-array", "join", "any", "subclass", "joined-subclass", "union-subclass"]);

/** Returns the relational structure declared by NHibernate mappings, with unresolved findings. */
export async function legacyNhibernateSchema(root: string, sourceCommit: string, files: readonly string[], expectedTables: readonly string[]) {
  const mappings = [...new Set(files)].filter(file => /\.hbm\.xml$/i.test(file)).sort();
  const tables = new Map<string, Table>();
  const classes = new Map<string, { table: string; id?: Column }>();
  const unresolved: (Source & { reason: string })[] = [];
  const pending: { table: Table; element: XmlElement; path: string; target: string }[] = [];
  for (const file of mappings) {
    let elements: XmlElement[];
    try { elements = xmlElements(await readLegacyText(root, file)); }
    catch { unresolved.push({ path: file, line: 1, reason: "Missing or unsupported NHibernate mapping file." }); continue; }
    const owner = (start: XmlElement) => {
      for (let current = start; current.parent >= 0; current = elements[current.parent]!) {
        const parent = elements[current.parent]!;
        if (parent.name === "class") return parent;
        if (opaque.has(parent.name)) return;
      }
    };
    for (const [index, element] of elements.entries()) {
      if (element.name !== "class" || !element.attrs.name) continue;
      const entity = simple(element.attrs.name);
      const table: Table = { name: clean(element.attrs.table ?? entity), source: { path: file, line: element.line }, columns: [] };
      if (tables.has(table.name)) { unresolved.push({ ...table.source, reason: "Duplicate NHibernate table mapping." }); continue; }
      const children = elements.map((child, at) => ({ child, at })).filter(({ child, at }) => at > index && owner(child) === element);
      const columnOf = (child: XmlElement, at: number) => {
        const nested = elements.find(item => item.parent === at && item.name === "column");
        return clean(child.attrs.column ?? nested?.attrs.name ?? child.attrs.name ?? "");
      };
      for (const { child, at } of children) {
        const source = { path: file, line: child.line };
        const nestedType = elements.find(item => item.parent === at && item.name === "type")?.attrs.name;
        if (["id", "property", "version", "timestamp", "key-property"].includes(child.name)) {
          const name = columnOf(child, at);
          const type = family(child.attrs.type ?? nestedType) ?? (child.name === "version" ? "integer" : child.name === "timestamp" ? "temporal" : undefined);
          if (!name || !type) { unresolved.push({ ...source, reason: "NHibernate column type cannot be determined." }); continue; }
          if (table.columns.some(column => column.name === name)) { unresolved.push({ ...source, reason: "Duplicate NHibernate column." }); continue; }
          const column = { name, type, primary: child.name === "id" || child.name === "key-property", source };
          table.columns.push(column);
          if (child.name === "id") classes.set(entity, { table: table.name, id: column });
        } else if (["many-to-one", "key-many-to-one"].includes(child.name) && child.attrs.class) {
          const name = columnOf(child, at);
          if (name) pending.push({ table, element: child, path: file, target: simple(child.attrs.class) });
        }
      }
      tables.set(table.name, table);
      if (!classes.has(entity)) classes.set(entity, { table: table.name });
    }
  }
  for (const { table, element, path: file, target } of pending) {
    const reference = classes.get(target), source = { path: file, line: element.line };
    const name = clean(element.attrs.column ?? element.attrs.name ?? "");
    if (!reference?.id || !name || table.columns.some(column => column.name === name)) {
      unresolved.push({ ...source, reason: "NHibernate foreign key cannot be resolved." });
      continue;
    }
    table.columns.push({ name, type: reference.id.type, primary: false, foreign: { table: reference.table, column: reference.id.name }, source });
  }
  for (const name of new Set(expectedTables.map(table => table.toUpperCase()))) if (!tables.has(name))
    unresolved.push({ path: "", line: 1, reason: `No NHibernate mapping for ${name}.` });
  for (const table of tables.values()) if (!table.columns.length) unresolved.push({ ...table.source, reason: "No NHibernate columns were established." });
  const payload = { version: 1, sourceCommit, tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sql: [], unresolved, migrationFiles: mappings };
  return { ...payload, sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
