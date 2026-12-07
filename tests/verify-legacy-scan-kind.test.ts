// Tests verify legacy scan kind.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { VerifyNamespace } from "../src/checks/verify-kind.ts";

test("Crossplane scans standalone SQL, embedded SQL and JSP/Action rules without executing legacy input",
  { skip: process.env.TF4_VERIFY_SCAN !== "1", timeout: 180_000 }, async () => {
    const cluster = new VerifyNamespace();
    try {
      await cluster.create();
      const pod = await cluster.job("legacy-scan", process.env.TF4_VERIFY_BUILDER_IMAGE ?? "", "exec sleep 150");
      const transfer = (name: string, content: Buffer) =>
        cluster.exec(pod, ["sh", "-ec", 'cat > "/work/$1"', "write", name], content);
      await Promise.all([
        ...["legacy-sql.ts", "legacy-embedded-sql.ts", "legacy-validation.ts"].map(async name =>
          transfer(name, await readFile(new URL(`../src/checks/${name}`, import.meta.url)))),
        transfer("writes.sql", Buffer.from("BEGIN\n UPDATE invoice SET amount=1;\nCOMMIT;\nEND;")),
        transfer("WriteAction.java", Buffer.from(`class WriteAction {
          String sql = "INSERT " + "INTO invoice VALUES (1)";
          String dynamic = "DELETE FROM " + relation;
          void validate() {
            if (form.getReference() == null) errors.add("reference", new ActionError("error.required"));
          }
        }`)),
        transfer("invoice.jsp", Buffer.from('<input name="reference" required>')),
      ]);
      const result = await cluster.exec(pod, ["node", "--experimental-strip-types", "--input-type=module", "-e", `
        import { scanLegacySql } from "/work/legacy-embedded-sql.ts";
        import { legacyValidation } from "/work/legacy-validation.ts";
        const files = ["writes.sql", "WriteAction.java", "invoice.jsp"];
        const writes = await scanLegacySql("/work", files);
        const validation = await legacyValidation("/work", new Map(files.map(file => [file,new Set(["invoice"])])), files);
        console.log(JSON.stringify({
          operations: writes.sites.map(site => [site.operation, site.table]).sort(),
          unresolved: writes.skipped.map(cite => [cite.path, cite.line]),
          rules: validation.rules.map(rule => [rule.unit, rule.field, rule.predicate, rule.source.path]).sort(),
        }));
      `]);
      assert.deepEqual(JSON.parse(result.toString()), {
        operations: [["insert", "INVOICE"], ["update", "INVOICE"]],
        unresolved: [["WriteAction.java", 3]],
        rules: [["invoice", "reference", "non-null", "WriteAction.java"], ["invoice", "reference", "required", "invoice.jsp"]],
      });
    } finally {
      await cluster.close();
    }
  });
