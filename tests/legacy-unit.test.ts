// Tests legacy unit.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { planLegacyInventory } from "../src/engine/legacy-plan.ts";
import { dispatchLegacyUnits, draftContext, registerLegacyUnitWorkflow } from "../src/engine/legacy-unit.ts";
import { DbosEsb, withClient } from "../src/esb/dbos.ts";
import { runQueue } from "../src/esb/run-queue.ts";
import { tempDir } from "./helpers.ts";

test("DBOS queues separate cited work units and records bounded, redacted context receipts", async () => {
  const root = tempDir("legacy-units");
  const runId = `legacy-unit-${randomUUID()}`;
  const run = path.join(root, runId);
  await mkdir(path.join(run, "source"), { recursive: true });
  const sources = [
    { path: "A.java", text: 'class A { String a = "ERR0001"; }', encoding: "utf-8" as const },
    { path: "B.java", text: 'class B { String b = "ERR0001"; }', encoding: "utf-8" as const },
    { path: "C.java", text: `class C { String c = "ERR0002"; /* ${"x".repeat(100)} */ }`, encoding: "utf-8" as const },
  ];
  await Promise.all(sources.map(source => writeFile(path.join(run, "source", source.path), source.text)));
  const inventory = extractLegacyInventory(sources, { errorCode: /^ERR\d{4}$/ });
  const plan = planLegacyInventory(inventory, [{ id: "backend", archetype: "api", dependsOn: [] }]);
  const esb = new DbosEsb();
  const work = registerLegacyUnitWorkflow(esb, () => root);
  const parent = esb.register("test.legacy-unit-parent", async () =>
    dispatchLegacyUnits(esb, work, runId, run, plan.units, inventory.nodes, 80));
  await esb.launch();
  try {
    await esb.registerQueue(runQueue);
    const handle = await esb.start(parent, runId, null, runQueue);
    assert.equal(await handle.result(), 1);
    const ids = plan.units.map((_, i) => `${runId}-context-${i + 1}`);
    const rows = await withClient(client => client.listWorkflows({ workflowIDs: ids, queueName: runQueue,
      loadInput: false, loadOutput: false }));
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.workflowName === "tf4.legacy-context-unit" && row.status === "SUCCESS"));
    const receipts = await Promise.all(plan.units.map((_, i) => readFile(path.join(run, "inventory", "units", `${i + 1}.json`), "utf8")));
    assert.ok(receipts.every(receipt => !receipt.includes("class ")));
    const decoded = receipts.map(receipt => JSON.parse(receipt));
    const ready = decoded.find(receipt => receipt.status === "context-ready");
    assert.equal(ready.filesRead, 2);
    assert.equal(ready.packets.length, 2);
    assert.ok(ready.packets.every((packet: { estimatedTokens: number; sha256: string }) =>
      packet.estimatedTokens <= 80 && /^[0-9a-f]{64}$/.test(packet.sha256)));
    assert.equal(decoded.filter(receipt => receipt.status === "context-blocked").length, 1);
    const ordinal = decoded.indexOf(ready) + 1;
    assert.deepEqual((await draftContext(run, ordinal, ready.id)).flat().map(line => line.path), ["A.java", "B.java"]);
    await writeFile(path.join(run, "source", "A.java"), sources[0]!.text.replace("String a", "String z"));
    await assert.rejects(draftContext(run, ordinal, ready.id), /does not match/);
  } finally { await esb.shutdown(); }
});
