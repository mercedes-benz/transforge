// Tests legacy live observations.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { PNG } from "pngjs";
import { produceSignedParity } from "../src/checks/legacy-live-observations.ts";
import { verifyRuntimeParity } from "../src/checks/signed-runtime-evidence.ts";

test("live observations sign DOM/SSIM, exact API error responses and nonempty approved database changes", async () => {
  const binding = { runId: "live-fixture", candidateSha: "a".repeat(40), imageDigest: `sha256:${"b".repeat(64)}` };
  const screenKey = generateKeyPairSync("ed25519"), apiKey = generateKeyPairSync("ed25519"), dbKey = generateKeyPairSync("ed25519");
  const image = new PNG({ width: 1280, height: 800 });
  image.data.fill(255);
  const capture = { image: PNG.sync.write(image).toString("base64"), receipt: "f".repeat(64),
    nodes: [{ tag: "MAIN", role: "main", rect: [0, 0, 1280, 800], style: "block" }] };
  let mutations = 0;
  const denied = async () => ({ status: 403, value: { code: "BATCH_NOT_ALLOWED" } });
  const cases = {
    screen: [{ id: "calendar", name: "Calendar shows working days", screen: {
      kind: "screen" as const, legacyPath: "/calendar", candidatePath: "/calendar", read: "main", inputs: [],
    } }],
    api: [{ id: "refuse-batch", name: "Unauthorised users cannot schedule a batch", expectedStatus: 403, legacy: denied, target: denied }],
    db: [{ id: "release-batch", name: "Releasing the batch changes its status", keys: ["id"],
      snapshot: async () => [{ id: 7, released: mutations > 0 }], mutate: async () => { mutations++; } }],
  };
  const config = {
    observedImageDigest: binding.imageDigest, minSsim: 0.99, legacyCapture: async () => capture, targetCapture: async () => capture,
    canMutate: (action: string) => action === "release-batch",
    keys: { "stagehand-screen": screenKey.privateKey, "api-parity": apiKey.privateKey, "postgres-db-diff": dbKey.privateKey },
  };
  await assert.rejects(produceSignedParity(binding, cases, { ...config, canMutate: () => false }), /not been approved/);
  await assert.rejects(produceSignedParity(binding, { ...cases, api: [{ ...cases.api[0]!,
    target: async () => ({ status: 403, value: { code: "OTHER" } }) }] }, config), /status or body/);
  assert.equal(mutations, 0);
  const receipts = await produceSignedParity(binding, cases, config);
  assert.equal(mutations, 1);
  const keys = { "stagehand-screen": screenKey.publicKey, "api-parity": apiKey.publicKey, "postgres-db-diff": dbKey.publicKey };
  assert.equal((await verifyRuntimeParity(binding, async () => receipts, keys)).passed, true);
  await assert.rejects(produceSignedParity(binding, cases, config), /empty or did not match/);
});
