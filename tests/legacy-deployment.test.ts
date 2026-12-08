// Tests legacy deployment.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { verifyLegacyDeployment, type DeployVerifier } from "../src/checks/legacy-deployment.ts";
import { liveNfrPlan, liveNfrProof } from "../src/checks/live-nfr-plan.ts";
import { approvedMutations, mutationPermission, recordMutationApproval } from "../src/engine/legacy-mutation.ts";
import { mutationDefinition, mutationDefinitionSha } from "../src/engine/legacy-mutation-definition.ts";

test("deployment requires healthy candidate digest and exact seed parity", async () => {
  const candidate = { runId: "deploy-fixture", candidateSha: "a".repeat(40), imageDigest: `sha256:${"b".repeat(64)}` };
  const row = { table: "ITEM", rows: 42, checksum: "c".repeat(64) };
  const source = { path: "ItemMapBuilder.java", line: 1 };
  const column = { name: "ID", type: "integer" as const, primary: true };
  const structure = { version: 1, sourceCommit: "a".repeat(40), sha256: "e".repeat(64),
    tables: [{ name: "ITEM", source, columns: [{ ...column, source }] }], unresolved: [], sql: [] };
  const deploy: DeployVerifier = async () => ({
    receipt: { ...candidate, gate: "deployment", observedImageDigest: candidate.imageDigest, tests: ["Boot and probe candidate"] },
    schemaValidated: true, dryRunAccepted: true, workload: "candidate",
    secretRefs: ["datasource"], image: `registry.example/candidate@${candidate.imageDigest}`,
    probes: { readiness: true, liveness: true }, healthy: true, datasourceCount: 1,
    flyway: { present: true, applied: true, history: [{ version: "1", checksum: 123, success: true }] },
    fixtureSchemaReferences: [], candidateSeed: [{ ...row }],
    observedSchema: [{ name: "item", columns: [column] }],
  });
  assert.equal((await verifyLegacyDeployment(candidate, structure, [row])).passed, false);
  assert.equal((await verifyLegacyDeployment(candidate, structure, [row], deploy)).passed, true);
  assert.equal((await verifyLegacyDeployment(candidate, structure, undefined, deploy)).passed, false);
  const moreTables = { ...structure, tables: [...structure.tables, { ...structure.tables[0]!, name: "OTHER" }] };
  assert.equal((await verifyLegacyDeployment(candidate, moreTables, [row], deploy)).passed, false);
  const deployBad: DeployVerifier = async () => ({ ...await deploy(candidate),
    image: `registry.example/candidate:latest@${candidate.imageDigest}`, candidateSeed: [{ ...row, rows: 43 }] });
  const bad = await verifyLegacyDeployment(candidate, structure, [row], deployBad);
  assert.deepEqual([bad.passed, bad.patchable, bad.failures.length], [false, true, 2]);
  const plan = liveNfrPlan.parse({ shiftJis: { encodePath: "/encode", decodePath: "/decode" } });
  const functional = { "shift-jis-adapter": true };
  const proof = liveNfrProof(candidate, plan, functional);
  const observe = async (nfr: unknown, verifier = deploy) =>
    verifyLegacyDeployment(candidate, structure, [row], async () => ({ ...await verifier(candidate), nfr }), plan);
  assert.deepEqual((await observe(proof)).nfrFunctional, functional);
  assert.deepEqual((await observe({ ...proof, receipt: { ...proof.receipt, candidateSha: "d".repeat(40) } })).nfrFunctional, {});
  assert.deepEqual((await observe({ ...proof, receipt: { ...proof.receipt, observedImageDigest: `sha256:${"d".repeat(64)}` } })).nfrFunctional, {});
  assert.deepEqual((await observe({ ...proof, planSha256: "d".repeat(64) })).nfrFunctional, {});
  assert.deepEqual((await observe(undefined)).nfrFunctional, {});
  assert.equal((await observe(proof, deployBad)).nfrFunctional, undefined);
});

test("mutation approvals stay scoped to an action, version, run and candidate", async () => {
  const runId = "mutation-fixture", stateVersion = "e".repeat(64), candidateSha = "a".repeat(40);
  const request = { method: "POST", encoding: "form", path: "/item.do", fields: { id: 7 } };
  const table = { schema: "public", table: "item" };
  const definition = mutationDefinition.parse({ actionId: "store-item", legacy: request, target: { ...request, path: "/api/item" },
    snapshot: { legacy: table, target: table, keys: [{ legacy: "id", target: "id", value: 7 }],
      columns: [{ legacy: "saved", target: "saved" }] } });
  const review = { actions: [definition, { ...definition, actionId: "delete-item" }], candidateSha };
  const definitionSha256 = mutationDefinitionSha(definition);
  const approval = { runId, candidateSha, stateVersion, actionId: "store-item", definitionSha256,
    by: "fixture-reviewer", at: new Date().toISOString() };
  assert.ok(!mutationPermission(review, [])("store-item"));
  await recordMutationApproval(approval);
  await recordMutationApproval(approval);
  const ids = await approvedMutations(runId, stateVersion, candidateSha);
  assert.deepEqual(ids, [{ action_id: "store-item", definition_sha256: definitionSha256 }]);
  const permission = mutationPermission(review, [...ids, { action_id: "unknown", definition_sha256: definitionSha256 }]);
  assert.deepEqual([permission("store-item"), permission("delete-item"), permission("unknown")], [true, false, false]);
  assert.deepEqual(await approvedMutations(runId, "f".repeat(64), candidateSha), []);
  assert.deepEqual(await approvedMutations(runId, stateVersion, "b".repeat(40)), []);
  assert.deepEqual(await approvedMutations("foreign-run", stateVersion, candidateSha), []);
  const changedRequest = { ...definition, legacy: { ...definition.legacy, fields: { id: 8 } } };
  const changedSnapshot = { ...definition, snapshot: { ...definition.snapshot, columns: [{ legacy: "other", target: "saved" }] } };
  assert.equal(mutationPermission({ ...review, actions: [changedRequest] }, ids)("store-item"), false);
  assert.equal(mutationPermission({ ...review, actions: [changedSnapshot] }, ids)("store-item"), false);
});
