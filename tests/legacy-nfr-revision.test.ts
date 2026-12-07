// Tests legacy nfr revision.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { git, writeJson } from "../src/engine/fsutil.ts";
import { bindPlanV2, usePlanV2 } from "../src/engine/legacy-plan-v2.ts";
import { revisionReceipt } from "../src/engine/legacy-slice-revision.ts";
import type { LegacySlice } from "../src/engine/legacy-slices.ts";
import { resolveNfrChoices, signNfrContract } from "../src/engine/nfr-contract.ts";
import { appendNfrRevision, nfrRevisionFile, readNfrRevision, resolveNfrRevision, reviseNfrRules } from "../src/engine/nfr-contract-revision.ts";
import { loadPlaybook } from "../src/playbook/schema.ts";
import { tempDir } from "./helpers.ts";

test("NFR revision appends once, binds the completed ledger, and touches only the delegated Mock choice", async () => {
  const runDir = tempDir("fixture-nfr-revision");
  const runId = path.basename(runDir);
  const candidate = path.join(runDir, "target");
  await Promise.all([mkdir(candidate), mkdir(path.join(runDir, "receipts"))]);
  git(candidate, ["init", "--quiet"]);
  git(candidate, ["commit", "--quiet", "--allow-empty", "-m", "generated"]);
  const commit = git(candidate, ["rev-parse", "HEAD"]);
  const ledger = path.join(runDir, "inventory/generation-slices/1.json");
  await writeJson(ledger, { id: "1".repeat(64), status: "generated", commit });
  const playbook = await loadPlaybook("playbooks/java-struts-to-spring-react.yaml");
  const pdf = playbook.spec!.nfrSchema.find(row => row.id === playbook.spec?.svfPdf?.nfr)!;
  const other = { ...pdf, id: "other", defaultSpec: "Other fixture requirement." };
  const choices = [pdf, other].map(({ id }) => ({ id, mode: "assume" as const }));
  const locked = resolveNfrChoices([pdf, other], choices)!;
  const contract = signNfrContract(runId, { choices, stateVersion: "a".repeat(64) }, locked, "fixture-approver",
    "2000-01-01T00:00:00.000Z");
  await writeJson(path.join(runDir, "nfr_contract.json"), contract);
  const delegation = { runId, delegatedBy: "fixture-owner", operator: "fixture-agent" };
  assert.equal(await appendNfrRevision(runDir, contract, pdf, "fixture-approver", { ...delegation, runId: "wrong" }), undefined);
  assert.equal(reviseNfrRules(contract, { ...pdf, banLegacyLibs: [] }), undefined);
  assert.equal(await readNfrRevision(runDir), undefined);
  const revised = reviseNfrRules(contract, pdf);
  assert.deepEqual(revised?.rules, [{ ...locked[0], mode: "twin-mock", spec: "headless-pdf" }, locked[1]]);
  const receipt = await appendNfrRevision(runDir, contract, pdf, "fixture-approver", delegation);
  assert.equal(receipt?.parentSha256, contract.sha256);
  assert.equal(receipt?.delegatedBy, delegation.delegatedBy);
  assert.equal(receipt?.operator, delegation.operator);
  assert.equal(receipt?.ledger.completed, 1);
  assert.equal(receipt?.ledger.candidate, commit);
  assert.deepEqual(resolveNfrRevision(contract, receipt!, playbook.spec), {
    rules: revised?.rules, packet: { sha256: receipt?.sha256, rule: revised?.rule,
      interface: { protocol: "svf-pdf-v1", endpoint: "/v1/render" } },
  });
  assert.throws(() => resolveNfrRevision({ ...contract, sha256: "b".repeat(64) }, receipt!, playbook.spec), /not bound/);
  assert.equal(await appendNfrRevision(runDir, contract, other, "fixture-approver", delegation), undefined);
  assert.deepEqual(await readNfrRevision(runDir), receipt);
  assert.deepEqual(JSON.parse(await readFile(path.join(runDir, "nfr_contract.json"), "utf8")), contract);
  assert.deepEqual(JSON.parse(await readFile(ledger, "utf8")), { id: "1".repeat(64), status: "generated", commit });
  await writeJson(ledger, { id: "1".repeat(64), status: "generated", commit, usage: { rawTokens: 60_000 } });
  await writeJson(path.join(runDir, revisionReceipt), { firstUnstarted: 1 });
  const prior: LegacySlice[] = [1, 2, 3].map((index) => ({
    id: String(index).repeat(64), estimatedRawTokens: 60_000,
    input: { rules: locked, architecture: undefined, entryPointSha256: "a".repeat(64), schemaSha256: undefined, traceabilitySha256: undefined,
      work: [{ unit: { id: String(index), track: "fixture", kind: "table" }, anchor: "fixture", context: [], phase: "source", packet: 1, packets: 1 }] },
  }));
  const updated = resolveNfrRevision(contract, receipt!, playbook.spec);
  await assert.rejects(bindPlanV2(runDir, prior, updated, receipt!, "", 150_000, 600_000, 80_000_000, 1), /exceeds 80,000,000/);
  const plan = await bindPlanV2(runDir, prior, updated, receipt!, "", 150_000, 600_000, 60_000, 1);
  assert.equal(plan.nfrRevisionSha256, receipt?.sha256);
  assert.deepEqual(plan.groups, [[[1, 0], [2, 0]]]);
  const rebuilt = await usePlanV2(runDir, prior, updated, receipt!, "", 150_000);
  assert.equal(rebuilt.firstUnstarted, 2);
  assert.equal(rebuilt.slices[0]?.id, prior[0]?.id);
  assert.deepEqual(rebuilt.slices[1]?.input.rules, updated.rules);
  assert.deepEqual(rebuilt.slices[1]?.input.work.map(row => row.unit.id), ["2", "3"]);
  await assert.rejects(usePlanV2(runDir, prior, updated, { ...receipt!, sha256: "f".repeat(64) }, "", 150_000), /not bound/);
  await writeFile(path.join(runDir, nfrRevisionFile), JSON.stringify({ ...receipt, by: "tampered" }));
  await assert.rejects(readNfrRevision(runDir), /integrity verification failed/);
});
