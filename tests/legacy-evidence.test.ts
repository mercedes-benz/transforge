// Tests legacy evidence.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import test from "node:test";
import { verifiedRuntimeReceipt } from "../src/checks/legacy-evidence.ts";
import { signRuntimeEvidence, verifyRuntimeParity, type LiveVerifier } from "../src/checks/signed-runtime-evidence.ts";

test("runtime evidence rejects foreign run, candidate, image, verifier and templated tests", () => {
  const candidate = { runId: "test-run", candidateSha: "a".repeat(40), imageDigest: `sha256:${"b".repeat(64)}` };
  const observed = { ...candidate, gate: "ui-parity", observedImageDigest: candidate.imageDigest,
    tests: ["Unauthenticated user cannot open the batch calendar"] };
  assert.deepEqual(verifiedRuntimeReceipt(candidate, "ui-parity", observed), observed);
  for (const altered of [
    { runId: "another-run" }, { candidateSha: "c".repeat(40) }, { gate: "business-parity" },
    { imageDigest: undefined }, { observedImageDigest: `sha256:${"a".repeat(64)}` },
    { tests: [] }, { tests: ["Open the Calendar", " open   THE calendar "] },
    { tests: ["Legacy Screen Check #1"] }, { tests: ["Legacy Screen Check 42"] },
    { tests: ["Check ${entity}"] }, { tests: ["Ｔｅｓｔ 8"] },
  ]) assert.equal(verifiedRuntimeReceipt(candidate, "ui-parity", { ...observed, ...altered }), undefined);
});

test("enterprise runtime gate requires trusted signatures from screen, API, and database verifiers", async () => {
  const candidate = { runId: "test-run", candidateSha: "a".repeat(40), imageDigest: `sha256:${"b".repeat(64)}` };
  const pairs = Object.fromEntries((["stagehand-screen", "api-parity", "postgres-db-diff"] as const)
    .map(verifier => [verifier, generateKeyPairSync("ed25519")])) as Record<LiveVerifier, { publicKey: KeyObject; privateKey: KeyObject }>;
  const keys = { "stagehand-screen": pairs["stagehand-screen"].publicKey, "api-parity": pairs["api-parity"].publicKey,
    "postgres-db-diff": pairs["postgres-db-diff"].publicKey };
  const receipts = (Object.keys(pairs) as LiveVerifier[]).map(verifier => signRuntimeEvidence(verifier, candidate,
    candidate.imageDigest, ["Unauthenticated user cannot open the batch calendar"], "d".repeat(64), pairs[verifier].privateKey));
  assert.equal((await verifyRuntimeParity(candidate)).passed, false);
  assert.equal((await verifyRuntimeParity(candidate, async () => receipts, keys)).passed, true);
  assert.equal((await verifyRuntimeParity(candidate, async () => [receipts[0]!, receipts[1]!, receipts[1]!], keys)).passed, false);
  assert.equal((await verifyRuntimeParity(candidate, async () => receipts.map(receipt => ({ ...receipt, evidenceSha256: "e".repeat(64) })), keys)).passed, false);
  assert.equal((await verifyRuntimeParity({ ...candidate, runId: "foreign" }, async () => receipts, keys)).passed, false);
});
