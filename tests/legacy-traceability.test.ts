// Tests legacy traceability.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { legacyJavaWriteSites } from "../src/checks/legacy-write-sites.ts";
import { git } from "../src/engine/fsutil.ts";
import { recordLegacyTraceability } from "../src/engine/legacy-traceability.ts";
import { recordFixtureTables } from "../src/engine/source-only-fixture-tables.ts";
import { tempDir } from "./helpers.ts";

test("legacy traceability freezes cited tables, error candidates, and Java write sites without treating them as parity", async () => {
  const run = tempDir("legacy-traceability");
  const source = path.join(run, "source");
  await mkdir(source);
  const files = [
    { path: "ItemPeer.java", text: 'class ItemPeer { String TABLE_NAME = "ITEM"; void save() { ItemPeer.doInsert(); } }' },
    { path: "Change.java", text: 'class Change { void change() {\n// ItemPeer.doDelete();\n String message = "ERR0001"; db.executeUpdate("UPDATE ITEM SET N=1"); em.persist(this);\n} }' },
    { path: "Bad.java", text: "class { " },
    { path: "messages.properties", text: "ERR0001=Unable to store an item" },
    { path: "db.sql", text: "-- fixture\nDELETE FROM ITEM WHERE N=0;" },
  ].map(file => ({ ...file, encoding: "utf-8" as const }));
  for (const file of files) await writeFile(path.join(source, file.path), file.text);
  const inventory = extractLegacyInventory(files, { errorCode: /^ERR\d{4}$/ }, [...files.map(file => file.path), "missing.sql"]);
  await recordLegacyTraceability(run, "f".repeat(40), inventory, []);
  const file = path.join(run, "inventory", "traceability-contract.json");
  const receipt = JSON.parse(await readFile(file, "utf8"));
  assert.match(receipt.sha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.sourceCommit, "f".repeat(40));
  assert.equal(receipt.coverage.discovered, receipt.coverage.mapped + receipt.coverage.unmapped.length);
  assert.equal(receipt.coverage.mapped, 0);
  assert.deepEqual(receipt.coverage.unscanned.map((item: { path: string }) => item.path), ["Bad.java", "missing.sql"]);
  assert.deepEqual(receipt.obligations.map((item: { kind: string; source: { operation?: string } }) =>
    [item.kind, item.source.operation]), [["error", undefined], ["table", undefined],
    ["write-site", "executeUpdate"], ["write-site", "persist"], ["write-site", "insert"],
    ["write-site", "update"], ["write-site", "delete"]]);
  assert.equal(receipt.obligations[2].source.line, 3);
  await recordLegacyTraceability(run, "f".repeat(40), inventory, []);
  assert.equal(JSON.parse(await readFile(file, "utf8")).sha256, receipt.sha256);
});

test("an undecodable legacy Java file does not suppress write sites in other files", async () => {
  const root = tempDir("legacy-encoding");
  await writeFile(path.join(root, "Bad.java"), Buffer.from([0x81]));
  await writeFile(path.join(root, "Good.java"), "class Good { void write() { ItemPeer.doInsert(); } }");
  const report = await legacyJavaWriteSites(root, ["Bad.java", "Good.java"]);
  assert.equal(report.files, 2);
  assert.deepEqual(report.skipped.map(file => file.path), ["Bad.java"]);
  assert.deepEqual(report.sites.map(site => [site.path, site.operation]), [["Good.java", "insert"]]);
});

test("fixture table review binds literal JDBC writes to Torque evidence and flags dynamic SQL", async () => {
  const run = tempDir("legacy-fixture-tables");
  await mkdir(path.join(run, "source"));
  const file = { path: "Change.java", encoding: "utf-8" as const, text:
    'class Change { void write() { a.executeUpdate("UPDATE ITEM SET N=1"); a.executeUpdate("DELETE FROM " + table); } }' };
  await writeFile(path.join(run, "source", file.path), file.text);
  git(path.join(run, "source"), ["init", "-q"]);
  git(path.join(run, "source"), ["add", "--", file.path]);
  git(path.join(run, "source"), ["commit", "-qm", "fixture source"]);
  const sourceCommit = git(path.join(run, "source"), ["rev-parse", "HEAD"]);
  const contract = await recordLegacyTraceability(run, sourceCommit, extractLegacyInventory([file], { errorCode: /^ERR\d+$/ }), []);
  const table = { name: "ITEM", source: { path: "MapBuilder.java", line: 1 }, columns: [] };
  const receipt = await recordFixtureTables(run, contract, { sourceCommit, tables: [table], sha256: "b".repeat(64) });
  assert.equal(receipt.contractSha256, contract.sha256);
  const writes = contract.obligations.filter(row => row.kind === "write-site" && row.source.kind === "jdbc-candidate");
  assert.deepEqual(receipt.obligations.filter(row => writes.some(write => write.id === row.id)), [
    { id: writes[0]?.id, table: "ITEM" },
    { id: writes[1]?.id, review: "No unambiguous literal JDBC write to a frozen Torque table." },
  ]);
});

test("fixture table review follows explicit Torque peer imports and inheritance without guessing table names", async () => {
  const run = tempDir("legacy-fixture-peers");
  const source = path.join(run, "source");
  await mkdir(source);
  const files = [
    ["InventoryPeer.java", 'package data; class InventoryPeer extends BaseInventoryPeer {}'],
    ["BaseInventoryPeer.java", 'package data; class BaseInventoryPeer { static final String TABLE_NAME = "ITEM"; }'],
    ["InventoryOther.java", 'package other; class InventoryPeer { static final String TABLE_NAME = "OTHER"; }'],
    ["Change.java", `package action;
import data.InventoryPeer;
class Change {
  void write() {
    InventoryPeer.doUpdate(criteria);
    other.InventoryPeer.doDelete(criteria);
    MissingPeer.doInsert(criteria);
  }
}`],
  ].map(([path, text]) => ({ path: path!, text: text!, encoding: "utf-8" as const }));
  for (const file of files) await writeFile(path.join(source, file.path), file.text);
  git(source, ["init", "-q"]);
  git(source, ["add", "--", ...files.map(file => file.path)]);
  git(source, ["commit", "-qm", "fixture source"]);
  const sourceCommit = git(source, ["rev-parse", "HEAD"]);
  const contract = await recordLegacyTraceability(run, sourceCommit, extractLegacyInventory(files, { errorCode: /^ERR\d+$/ }), []);
  const table = { name: "ITEM", source: { path: "BaseInventoryPeer.java", line: 1 }, columns: [] };
  const receipt = await recordFixtureTables(run, contract, { sourceCommit, sha256: "b".repeat(64), tables: [table] });
  const [matching, absentFromSchema, unknownPeer] = receipt.obligations;
  assert.equal(matching?.table, "ITEM");
  assert.ok(absentFromSchema?.review);
  assert.ok(unknownPeer?.review);
});

test("fixture table review resolves constant SQL from a private same-class helper but not dynamic SQL", async () => {
  const run = tempDir("legacy-fixture-constant-sql"), source = path.join(run, "source");
  await mkdir(source);
  const file = { path: "Change.java", encoding: "utf-8" as const, text: `class Change {
    private static final String TARGET = "ITEM";
    private String statement() { return "UPDATE " + TARGET + " SET N=1"; }
    private String first() { return statement(); }
    void change() { db.executeUpdate(first()); db.executeUpdate(runtimeStatement()); }
  }` };
  await writeFile(path.join(source, file.path), file.text);
  git(source, ["init", "-q"]);
  git(source, ["add", "--", file.path]);
  git(source, ["commit", "-qm", "fixture source"]);
  const sourceCommit = git(source, ["rev-parse", "HEAD"]);
  const contract = await recordLegacyTraceability(run, sourceCommit, extractLegacyInventory([file], { errorCode: /^ERR\d+$/ }), []);
  const table = { name: "ITEM", source: { path: "MapBuilder.java", line: 1 }, columns: [] };
  const mapped = await recordFixtureTables(run, contract, { sourceCommit, tables: [table], sha256: "b".repeat(64) });
  assert.deepEqual(mapped.obligations.map(row => row.table), ["ITEM", undefined]);
});

test("fixture table review follows qualified same-class SQL but not other or shadowed receivers", async () => {
  const root = tempDir("fixture-qualified-sql");
  await writeFile(path.join(root, "Change.java"), `class Change {
    private static final String TABLE = "ITEM";
    private static String statement() { return "UPDATE " + Change.TABLE + " SET N=1"; }
    private String local() { return Change.statement(); }
    void write(Change other) { db.executeUpdate(this.local()); db.executeUpdate(other.local()); }
  }`);
  await writeFile(path.join(root, "Shadow.java"), `class Shadow {
    private static String statement() { return "UPDATE ITEM SET N=1"; }
    void write(Object Shadow) { db.executeUpdate(Shadow.statement()); }
  }`);
  const result = await legacyJavaWriteSites(root, ["Change.java", "Shadow.java"]);
  assert.deepEqual(result.sqlConstants.map(site => [site.path, site.sql]), [["Change.java", "UPDATE ITEM SET N=1"]]);
});

test("fixture table review follows a stable JDBC prepared statement to its zero-argument write", async () => {
  const root = tempDir("fixture-prepared-sql");
  await writeFile(path.join(root, "Change.java"), `import java.sql.PreparedStatement;
    class Change {
      void write(java.sql.Connection connection, String dynamic) throws Exception {
        String sql = "UPDATE ITEM SET N=1";
        PreparedStatement stable = connection.prepareStatement(sql);
        PreparedStatement changed = connection.prepareStatement(sql);
        PreparedStatement unknown = connection.prepareStatement(dynamic);
        changed = unknown;
        stable.executeUpdate();
        changed.executeUpdate();
        unknown.executeUpdate();
      }
    }`);
  const result = await legacyJavaWriteSites(root, ["Change.java"]);
  assert.deepEqual(result.sqlConstants.map(site => [site.line, site.sql]),
    [[5, "UPDATE ITEM SET N=1"], [6, "UPDATE ITEM SET N=1"], [9, "UPDATE ITEM SET N=1"]]);
});

test("fixture table review maps an explicit Torque criteria deletion target and leaves dynamic targets for review", async () => {
  const run = tempDir("legacy-fixture-criteria-delete"), source = path.join(run, "source");
  await mkdir(source);
  const file = { path: "Change.java", encoding: "utf-8" as const, text: `import org.apache.torque.util.BasePeer;
  class Change {
    private static final String TABLE_NAME = "ITEM";
    void change() { BasePeer.doDelete(criteria, TABLE_NAME); BasePeer.doDelete(criteria, lookupTable()); }
  }` };
  await writeFile(path.join(source, file.path), file.text);
  git(source, ["init", "-q"]);
  git(source, ["add", "--", file.path]);
  git(source, ["commit", "-qm", "fixture source"]);
  const sourceCommit = git(source, ["rev-parse", "HEAD"]);
  const contract = await recordLegacyTraceability(run, sourceCommit, extractLegacyInventory([file], { errorCode: /^ERR\d+$/ }), []);
  const table = { name: "ITEM", source: { path: "MapBuilder.java", line: 1 }, columns: [] };
  const mapped = await recordFixtureTables(run, contract, { sourceCommit, tables: [table], sha256: "b".repeat(64) });
  assert.deepEqual(mapped.obligations.map(row => row.table), ["ITEM", undefined]);
});

test("fixture table review resolves stable local SQL and leaves reassigned and ambiguous locals for review", async () => {
  const run = tempDir("legacy-fixture-local-sql"), source = path.join(run, "source");
  await mkdir(source);
  const file = { path: "Change.java", encoding: "utf-8" as const, text: `class Change {
    private String statement() { return "UPDATE ITEM SET N=1"; }
    void change(boolean useOther) {
      String sql = statement();
      db.executeUpdate(sql);
      String changed = "UPDATE ITEM SET N=2";
      if (useOther) changed = runtimeStatement();
      db.executeUpdate(changed);
      String suffix = "UPDATE ITEM SET N=3";
      suffix += runtimeStatement();
      db.executeUpdate(suffix);
      { String ambiguous = "UPDATE ITEM SET N=4"; db.executeUpdate(ambiguous); }
      { String ambiguous = runtimeStatement(); db.executeUpdate(ambiguous); }
    }
  }` };
  await writeFile(path.join(source, file.path), file.text);
  git(source, ["init", "-q"]);
  git(source, ["add", "--", file.path]);
  git(source, ["commit", "-qm", "fixture source"]);
  const sourceCommit = git(source, ["rev-parse", "HEAD"]);
  const contract = await recordLegacyTraceability(run, sourceCommit, extractLegacyInventory([file], { errorCode: /^ERR\d+$/ }), []);
  const table = { name: "ITEM", source: { path: file.path, line: 1 }, columns: [] };
  const mapped = await recordFixtureTables(run, contract, { sourceCommit, tables: [table], sha256: "b".repeat(64) });
  const jdbcIds = new Set(contract.obligations.flatMap(row =>
    row.kind === "write-site" && row.source.kind === "jdbc-candidate" ? [row.id] : []));
  assert.deepEqual(mapped.obligations.filter(row => jdbcIds.has(row.id)).map(row => row.table),
    ["ITEM", undefined, undefined, undefined, undefined]);
});
