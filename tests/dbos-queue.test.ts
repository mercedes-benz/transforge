// Tests dbos queue.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { DbosEsb, defaultDatabaseUrl, withClient } from "../src/esb/dbos.ts";
import { runQueue, runQueueDepth } from "../src/esb/run-queue.ts";

test("the run queue counts waiting workflows and dispatches them to a DBOS worker", async () => {
  const esb = new DbosEsb();
  const name = "test.queue-dispatch";
  const workflow = esb.register(name, async (input: string) => input);
  const id = `queue-fixture-${randomUUID()}`;
  await esb.launch();
  await esb.shutdown();
  const baseline = await runQueueDepth();
  await withClient(client => client.enqueue({ workflowName: name, workflowID: id, queueName: runQueue }, "dispatched"));
  assert.equal(await runQueueDepth(), baseline + 1);
  await esb.launch();
  try {
    await esb.registerQueue(runQueue);
    assert.equal(await esb.result(id), "dispatched");
    const direct = await esb.start(workflow, `${id}-direct`, "also dispatched", runQueue);
    assert.equal(await direct.result(), "also dispatched");
    assert.equal(await runQueueDepth(), baseline);
  } finally { await esb.shutdown(); }
});

test("a runtime worker can launch against a separately migrated database", async context => {
  await DBOS.migrate(defaultDatabaseUrl);
  const previous = process.env.TF4_RUNTIME_DB_MIGRATIONS;
  context.after(() => {
    if (previous === undefined) delete process.env.TF4_RUNTIME_DB_MIGRATIONS;
    else process.env.TF4_RUNTIME_DB_MIGRATIONS = previous;
  });
  process.env.TF4_RUNTIME_DB_MIGRATIONS = "0";
  const esb = new DbosEsb();
  await esb.launch();
  try { assert.ok(DBOS.isInitialized()); }
  finally { await esb.shutdown(); }
});
