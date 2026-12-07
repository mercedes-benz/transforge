// Tests nfr contract.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { nfrTopic, nfrWaiting, readNfrContract, resolveNfrChoices, saveNfrContract, signNfrContract } from "../src/engine/nfr-contract.ts";
import { lockNfrContract } from "../src/engine/nfr-stage.ts";
import { DbosEsb, withClient } from "../src/esb/dbos.ts";
import { nfrChoice } from "../src/playbook/nfr-schema.ts";
import { git } from "../src/engine/fsutil.ts";
import { recordSourceOnly, sourceOnlyEvidence } from "../src/engine/source-only.ts";
import { loadPlaybook } from "../src/playbook/schema.ts";
import { tempDir } from "./helpers.ts";

test("NFR definitions resolve only supported modes and lock a digest-checked human choice through DBOS", async () => {
  const schema = (await loadPlaybook("playbooks/java-struts-to-spring-react.yaml")).spec!.nfrSchema;
  assert.equal(schema.find(row => row.card?.icon === "storage")?.twinModule, "minio-s3");
  assert.equal((await loadPlaybook("playbooks/apple2-6502-html5.yaml")).spec?.nfrSchema.length, 3);
  const choices = schema.map(row => {
    const mode = row.id === "production-calendar" ? "provide" : row.defaultMode;
    return nfrChoice.parse({ id: row.id, mode, ...(mode === "provide" ? { spec: "Synthetic operator specification." } : {}) });
  });
  assert.equal(resolveNfrChoices(schema, choices.filter(choice => choice.id !== "production-calendar")), undefined);
  assert.equal(resolveNfrChoices(schema, choices.map(choice => choice.id === "production-calendar" ? { id: choice.id, mode: "twin-mock" } : choice)), undefined);
  assert.equal(resolveNfrChoices(schema, [...choices, choices[0]!]), undefined);
  const rules = resolveNfrChoices(schema, choices);
  assert.ok(rules);
  assert.ok(rules.some(rule => rule.mode === "assume" && rule.banLegacyLibs.includes("hulft")));
  const runId = `nfr-test-${randomUUID()}`;
  const root = tempDir("nfr-contract");
  const input = { stateVersion: "a".repeat(64), choices };
  const receipt = signNfrContract(runId, input, rules, "fixture-approver", new Date().toISOString());
  let waiting!: () => void;
  const ready = new Promise<void>(resolve => { waiting = resolve; });
  const esb = new DbosEsb();
  const workflow = esb.register("test.nfr-contract", async () => lockNfrContract(
    { esb, run: (name, fn) => esb.step(name, fn) }, runId, root, schema,
    async state => { assert.equal(state, nfrWaiting); waiting(); return state; }, "https://git.example.test/FixtureTarget.git",
  ));
  await esb.launch();
  try {
    const handle = await esb.start(workflow, runId, null);
    await ready;
    assert.equal(await readNfrContract(runId), undefined);
    assert.equal(await saveNfrContract({ ...receipt, by: "tampered-user" }), false);
    const mismatched = signNfrContract(runId, input,
      rules.map(rule => rule.id === "production-calendar" ? { ...rule, mode: "assume" as const } : rule),
      receipt.by, receipt.at);
    assert.equal(await saveNfrContract(mismatched), false);
    assert.equal(await readNfrContract(runId), undefined);
    assert.equal(await saveNfrContract(receipt), true);
    assert.equal(await saveNfrContract({ ...receipt, by: "other-user" }), false);
    const delegation = { operator: "fixture-agent", delegatedBy: "fixture-owner" };
    const delegated = signNfrContract(runId, input, rules, receipt.by, receipt.at, delegation);
    assert.equal(await saveNfrContract(delegated), false);
    const delegatedId = `${runId}-delegated`;
    const delegatedReceipt = signNfrContract(delegatedId, input, rules, receipt.by, receipt.at, delegation);
    assert.equal(await saveNfrContract({ ...delegatedReceipt, delegatedBy: "tampered-owner" }), false);
    assert.equal(await saveNfrContract(delegatedReceipt), true);
    assert.deepEqual(await readNfrContract(delegatedId), delegatedReceipt);
    await withClient(client => client.send(runId, { sha256: receipt.sha256 }, nfrTopic, receipt.sha256));
    assert.deepEqual(await handle.result(), rules);
    assert.deepEqual(JSON.parse(await readFile(path.join(root, "nfr_contract.json"), "utf8")), receipt);
    const report = await readFile(path.join(root, "docs/parity-reports/fixturetarget-parity.md"), "utf8");
    assert.match(report, /production-calendar: \*\*Provided\*\*/);
    assert.match(report, /encoding: \*\*Assumed\*\*/);
    assert.ok(report.includes(receipt.sha256));
  } finally { await esb.shutdown(); }
});

test("Console shows an assumption without enabling Mock when there is no twin module", async () => {
  const file = "../console/nfr-contract.mjs";
  const { nfrModePresentation } = await import(file);
  const row = { defaultSpec: "Use the locked default.", banLegacyLibs: [] };
  assert.deepEqual(nfrModePresentation(row, "assume", true), {
    mock: false, assumed: true, warning: "No twin module is defined. This requirement is assumed, not mocked.",
  });
  assert.equal(nfrModePresentation(row, "twin-mock", true).mock, false);
  assert.equal(nfrModePresentation({ ...row, twinModule: "fixture" }, "twin-mock", true, ["fixture"]).mock, true);
});

test("source-only reports only locked and ready clock and seed fixtures as assumptions", async () => {
  const schema = (await loadPlaybook("playbooks/java-struts-to-spring-react.yaml")).spec!.nfrSchema;
  const rules = resolveNfrChoices(schema, schema.map(row => nfrChoice.parse({ id: row.id, mode: row.defaultMode,
    ...(row.defaultMode === "provide" && { spec: "Synthetic specification" }) })))!;
  const settings = { scheduleNfr: "production-calendar", databaseNfr: "database-baseline" };
  const twins = ["virtual-clock", "generated-seed-db"];
  assert.throws(() => sourceOnlyEvidence(settings, rules, twins.slice(0, 1), "a".repeat(64)), /generated-seed-db/);
  const evidence = sourceOnlyEvidence(settings, rules, twins, "a".repeat(64));
  assert.equal(evidence.gates["live-baseline-parity"], "DEFERRED");
  assert.equal(evidence.inputs["database-access"].status, "ASSUMED");
  const root = tempDir("source-only");
  await mkdir(path.join(root, "docs/parity-reports"), { recursive: true });
  await writeFile(path.join(root, "docs/parity-reports/fixture-parity.md"), "# Locked NFRs\n");
  const target = path.join(root, "target");
  await mkdir(target);
  git(target, ["init", "--quiet"]);
  await recordSourceOnly(root, "https://git.example.test/work/fixture", evidence, "test-operator");
  assert.match(git(target, ["show", "HEAD:README.md"]), /Unverified parity/);
  assert.match(await readFile(path.join(root, "docs/parity-reports/fixture-parity.md"), "utf8"), /live-crawl: \*\*DEFERRED\*\*/);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "inventory/source-only-metrics.json"), "utf8")), evidence);
});
