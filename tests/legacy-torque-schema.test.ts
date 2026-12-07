// Tests legacy torque schema.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { readSeedExport, summarizeSeedRows } from "../src/checks/legacy-seed-export.ts";
import { legacyTorqueSchema, torqueSchemaMatches } from "../src/checks/legacy-torque-schema.ts";
import { tempDir } from "./helpers.ts";

test("Torque structure cross-checks peer constants and map types and keys against observed PostgreSQL structure", async () => {
  const root = tempDir("torque-schema");
  const files = {
    "BaseItemPeer.java": 'class BaseItemPeer { static String TABLE_NAME = "ITEM"; static String ID = "ITEM.ID"; static String NAME = "ITEM.NAME"; }',
    "ItemMapBuilder.java": `class ItemMapBuilder {
      void map() {
        dbMap.addTable("ITEM");
        TableMap tMap = dbMap.getTable("ITEM");
        ColumnMap column = new ColumnMap("ITEM.ID", tMap);
        column.setType(new Integer(0));
        column.setPrimaryKey(true);
        tMap.addColumn(column);
        column = new ColumnMap("ITEM.NAME", tMap);
        column.setType(new String());
        tMap.addColumn(column);
      }
    }`,
    "updates.sql": "BEGIN\n UPDATE item SET name = 'INSERT INTO something';\n COMMIT;\nEND;\n/",
  };
  await Promise.all(Object.entries(files).map(([file, text]) => writeFile(path.join(root, file), text)));
  const contract = await legacyTorqueSchema(root, "a".repeat(40), Object.keys(files), ["ITEM"]);
  assert.deepEqual(contract.unresolved, []);
  assert.deepEqual(contract.sql.map(({ table, operation, line }) => ({ table, operation, line })),
    [{ table: "ITEM", operation: "update", line: 2 }]);
  const actual = [{ name: "item", columns: [
    { name: "name", type: "text", primary: false }, { name: "id", type: "integer", primary: true },
  ] }];
  assert.equal(torqueSchemaMatches(contract, actual), true);
  assert.equal(torqueSchemaMatches(contract, [{ ...actual[0], columns: [{ name: "id", type: "decimal", primary: false }] }]), false);
  await writeFile(path.join(root, "updates.sql"), "ALTER TABLE item DROP COLUMN name;");
  const uncertain = await legacyTorqueSchema(root, "a".repeat(40), Object.keys(files), ["ITEM"]);
  assert.equal(uncertain.unresolved[0]?.path, "updates.sql");
  assert.equal(torqueSchemaMatches(uncertain, actual), false);
});

test("sanitized seed requires a pinned complete export and distinguishes explicit empty tables from missing data", async () => {
  const root = tempDir("seed-export");
  const sourceCommit = "a".repeat(40);
  const tables = [{ name: "ITEM", columns: [{ name: "ID" }] }, { name: "EMPTY", columns: [{ name: "ID" }] }];
  const pinned = async (tables: { table: string; rows: { id: number }[] }[]) => {
    const data = JSON.stringify({ version: 1, sourceCommit, tables });
    await writeFile(path.join(root, "export.json"), data);
    return { path: "export.json", sha256: createHash("sha256").update(data).digest("hex") };
  };
  const item = { table: "item", rows: [{ id: 2 }, { id: 1 }] };
  const partial = await pinned([item]);
  await assert.rejects(readSeedExport(root, partial, sourceCommit, tables), /exact legacy schema/);
  const complete = await pinned([item, { table: "empty", rows: [] }]);
  await assert.rejects(readSeedExport(root, partial, sourceCommit, tables), /digest does not match/);
  assert.deepEqual(await readSeedExport(root, complete, sourceCommit, tables),
    [summarizeSeedRows("EMPTY", []), summarizeSeedRows("ITEM", [{ ID: 1 }, { ID: 2 }])]);
  await assert.rejects(readSeedExport(root, complete, "b".repeat(40), tables), /exact legacy schema/);
});
