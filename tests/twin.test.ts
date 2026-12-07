// Tests twin.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { runDocumentation } from "../modules/doc-runner/index.ts";
import { buildSchemaGraph } from "../modules/graph-domain-builder/index.ts";
import { extractLiquibase } from "../modules/salvage-java-decompiler/index.ts";
import { compareApi, parityLoop, responseProjection } from "../modules/twin-browser-api/index.ts";
import { loadTwinPlaybook } from "../modules/twin-browser-api/playbook.ts";
import { compareMutation } from "../modules/twin-db-diff/index.ts";
import { tempDir } from "./helpers.ts";

test("Liquibase graph extraction feeds documentation from a verified checkout and recorded receipts", async () => {
  const root = tempDir("twin-docs");
  await writeFile(path.join(root, "main.xml"), `<databaseChangeLog><include file="tables.xml"/></databaseChangeLog>`);
  await writeFile(path.join(root, "tables.xml"), `<databaseChangeLog><changeSet id="1" author="fixture">
    <createTable tableName="parent"/><createTable tableName="child"/>
    <addForeignKeyConstraint baseTableName="child" referencedTableName="parent"/>
  </changeSet></databaseChangeLog>`);
  const graph = buildSchemaGraph(await extractLiquibase(root, "main.xml"));
  assert.deepEqual(graph.links, [{ from: "child", to: "parent", label: "foreign key" }]);
  const receiptsDir = path.join(root, "receipts");
  await mkdir(receiptsDir);
  await writeFile(path.join(receiptsDir, "001-test.json"), JSON.stringify({ label: "test", usage: { inputTokens: 2, outputTokens: 3 }, stoppedForBudget: false }));
  const files = await runDocumentation({ runId: "sample", title: "Example", graph: { load: async () => graph },
    receiptsDir, outputDir: path.join(root, "docs"), legacy: [], target: [], run: [], deploy: [], cutover: [],
    parity: { status: "stagnated", checks: [{ id: "case", passed: false }] } });
  assert.equal(files.length, 5);
  assert.match(await readFile(path.join(root, "docs/parity-summary.md"), "utf8"), /0\/1 checks passed.*\n[\s\S]+2 input \/ 3 output/);
  await writeFile(path.join(root, "unsafe.xml"), `<!DOCTYPE schema [<!ENTITY remote SYSTEM "file:///not-read">]><schema>&remote;</schema>`);
  await assert.rejects(extractLiquibase(root, "unsafe.xml"), /without DTD/);
});

test("the twin loop records response mismatches and stops after repeating the same failing cases", async () => {
  const playbook = await loadTwinPlaybook("playbooks/openmrs-to-spring-boot-react.yaml");
  assert.ok(playbook.documentation);
  const server = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.method === "POST") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      response.end(Buffer.concat(chunks));
      return;
    }
    response.end(JSON.stringify({ code: request.url === "/before" ? 1 : 2 }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const info = server.address();
    assert.ok(info && typeof info === "object");
    const twin = { base: new URL(`http://127.0.0.1:${info.port}`) };
    const result = await parityLoop(5, async () => [await compareApi({ legacy: twin, target: twin }, {
      id: "api", method: "GET", path: { legacy: "/before", target: "/after" }, expectedStatus: 200,
      compare: body => (body as { code: number }).code,
    })]);
    assert.equal(result.status, "stagnated");
    assert.equal(result.rounds.length, 2);
    assert.deepEqual(result.rounds[1]?.[0], { id: "api", expected: { legacy: 200, target: 200 },
      passed: false, legacyStatus: 200, targetStatus: 200, bodyMatches: false });
    await assert.rejects(compareApi({ legacy: twin, target: twin }, { id: "foreign", method: "GET", path: "http://example.invalid", expectedStatus: 200 }), /restricted/);
    const posted = await compareApi({ legacy: twin, target: twin }, {
      id: "post", method: "POST", path: "/", expectedStatus: 200, bodyBySide: { legacy: { a: 1 }, target: { a: 2 } },
      compare: (body, side) => {
        assert.deepEqual(body, { a: side === "legacy" ? 1 : 2 });
        return true;
      },
    });
    assert.equal(posted.passed, true);
    assert.deepEqual(responseProjection({ resourceType: "Bundle", entries: [{ id: "foreign-id" }] }, ["resourceType"], ["entries"]), ["Bundle", 1]);
    assert.throws(() => responseProjection({ entries: {} }, [], ["entries"]), /required array/);
  } finally { server.close(); }
});

test("the SQL twin comparison distinguishes matching row additions from divergent value changes", async () => {
  let after = false;
  const run = (target: string) => compareMutation({
    id: "write", keys: ["key"],
    snapshot: async side => after ? [{ key: "1", value: side === "target" ? target : "legacy" }] : [],
    mutate: async () => { after = true; },
  });
  assert.equal((await run("legacy")).passed, true);
  after = false;
  const mismatch = await run("different");
  assert.equal(mismatch.passed, false);
  assert.deepEqual(mismatch.target, { added: 1, removed: 0, changed: 0 });
});
