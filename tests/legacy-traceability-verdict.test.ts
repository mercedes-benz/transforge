// Tests cited traceability verdict and source extraction.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { scanLegacySql } from "../src/checks/legacy-embedded-sql.ts";
import { verifyLegacyTraceability, type TraceabilityVerifier } from "../src/checks/legacy-traceability-gate.ts";
import { legacyValidation } from "../src/checks/legacy-validation.ts";
import { git } from "../src/engine/fsutil.ts";
import { recordLegacyTraceability } from "../src/engine/legacy-traceability.ts";
import { tempDir } from "./helpers.ts";

test("traceability maps cited counterparts only with matching independent query, write-diff and negative evidence", async () => {
  const run = tempDir("traceability-gates"), sourceDir = path.join(run, "source"), targetDir = path.join(run, "target");
  const fill = async (root: string, contents: Record<string, string>) => {
    await mkdir(root);
    git(root, ["init", "-q"]);
    for (const [file, text] of Object.entries(contents)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    git(root, ["add", "--", ...Object.keys(contents)]);
    git(root, ["commit", "-qm", "traceability fixture"]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  const legacy = {
    "ItemPeer.java": 'class ItemPeer { String TABLE_NAME = "ITEM"; }',
    "Action.java": 'class Action {\n void submit() { ItemPeer.doInsert(); }\n void bad() { throw new IllegalArgumentException("ERR0001"); }\n}',
  };
  const sourceCommit = await fill(sourceDir, legacy);
  const java = "backend/src/main/java/Item.java", sql = "backend/src/main/resources/db/migration/V1__items.sql";
  const candidateSha = await fill(targetDir, {
    [java]: '@jakarta.persistence.Table(name = "ITEM")\nclass Item {\n void submit() { db.persist(this); }\n void bad() { throw new IllegalArgumentException("ERR0001"); }\n}',
    [sql]: "CREATE TABLE ITEM (id int);",
  });
  const inventory = extractLegacyInventory(Object.entries(legacy).map(([path, text]) => ({ path, text, encoding: "utf-8" })),
    { errorCode: /^ERR\d+$/ });
  const contract = await recordLegacyTraceability(run, sourceCommit, inventory, []);
  const imageDigest = `sha256:${"a".repeat(64)}`;
  const candidate = { runId: "fixture", candidateSha, imageDigest };
  const input = { ...candidate, candidate, sourceDir, targetDir, contract, canMutate: () => true };
  const id = (kind: string) => contract.obligations.find(row => row.kind === kind)!.id;
  const hash = "a".repeat(64), changed = "b".repeat(64);
  const measure: TraceabilityVerifier = async () => ({
    runId: input.runId, candidateSha, contractSha256: contract.sha256,
    receipt: { ...candidate, gate: "traceability", observedImageDigest: imageDigest,
      tests: ["reject invalid item", "read item balance", "store item and compare database change"] },
    observations: [
      { kind: "error", id: id("error"), trigger: { path: "Action.java", line: 3 }, counterpart: { path: java, line: 4 },
        negativeCase: "reject an invalid item", legacyCode: "ERR0001", targetCode: "ERR0001" },
      { kind: "table", id: id("table"), entity: { path: java, line: 1 }, migration: { path: sql, line: 1 },
        queryCase: "read one item", table: "ITEM", query: { legacy: hash, target: hash } },
      { kind: "write-site", id: id("write-site"), counterpart: { path: java, line: 3 },
        chain: [{ path: "Action.java", line: 1 }, { path: "Action.java", line: 2 }], changeCase: "record a new item",
        before: { legacy: hash, target: hash }, after: { legacy: changed, target: changed } },
    ],
    validation: { target: [], unresolved: [] },
  });
  const absent = await verifyLegacyTraceability(input);
  assert.deepEqual([absent.traceability, absent.validation], [false, false]);
  const accepted = await verifyLegacyTraceability(input, measure);
  assert.deepEqual([accepted.traceability, accepted.validation, accepted.coverage.mapped], [true, true, 3]);
  let exercised = false;
  const disabled = await verifyLegacyTraceability({ ...input, canMutate: () => false }, context => {
    exercised = true;
    return measure(context);
  });
  assert.equal(exercised, false);
  assert.equal(disabled.traceability, false);
  const rejected = await verifyLegacyTraceability(input, async () => {
    const evidence = await measure(input);
    const write = evidence.observations.find(row => row.kind === "write-site")!;
    if (write.kind === "write-site") write.after.target = hash;
    evidence.validation!.target.push({ unit: "submit", field: "item", predicate: "required", arguments: [],
      source: { path: java, line: 3 } });
    return evidence;
  });
  assert.deepEqual([rejected.traceability, rejected.validation], [false, false]);
  assert.equal(rejected.coverage.unmapped[0]?.kind, "write-site");
  assert.equal(rejected.invented[0]?.field, "item");
  const stale = await verifyLegacyTraceability(input, async () => ({ ...await measure(input), runId: "different-run" }));
  assert.equal(stale.coverage.mapped, 0);
});

test("static SQL and JSP/Action rule extraction cite source lines and disclose unresolved expressions", async () => {
  const root = tempDir("legacy-rules");
  const files = {
    "FormAction.java": `class FormAction {
      String query = "UP" + "DATE ITEM SET N=1";
      String dynamic = "DELETE FROM " + table;
      void validate() {
        if (form.getQuantity().length() > 8) errors.add("quantity", new ActionMessage("error.limit"));
        if (differentMethod()) errors.add("quantity", new ActionMessage("error.complex"));
      }
    }`,
    "entry.jsp": `<%-- <input name="commented" required> --%>
      <input name="quantity" maxlength="8" required>
      <input name="color" maxlength="<%= limit %>">
      <% String sql = "INSERT INTO ITEM VALUES (1)"; %>`,
    "malformed.sql": "UPDATE ITEM SET ;\nINSERT INTO ITEM;",
  };
  await Promise.all(Object.entries(files).map(([file, value]) => writeFile(path.join(root, file), value)));
  const names = Object.keys(files);
  const result = await scanLegacySql(root, names);
  assert.deepEqual(result.sites.map(({ path, line, operation, table }) => [path, line, operation, table]),
    [["FormAction.java", 2, "update", "ITEM"], ["entry.jsp", 4, "insert", "ITEM"]]);
  assert.deepEqual(result.skipped.map(({ path, line }) => [path, line]), [["FormAction.java", 3], ["malformed.sql", 1], ["malformed.sql", 2]]);
  const validation = await legacyValidation(root, new Map(names.map(path => [path, new Set(["submit"])])), names);
  assert.deepEqual(validation.rules.map(({ unit, field, predicate, arguments: args }) => [unit, field, predicate, args]),
    [["submit", "quantity", "maxlength", ["8"]], ["submit", "quantity", "maxlength", ["8"]], ["submit", "quantity", "required", []]]);
  assert.deepEqual(validation.unresolved.map(({ path, line }) => [path, line]), [["FormAction.java", 6], ["entry.jsp", 3]]);
});
