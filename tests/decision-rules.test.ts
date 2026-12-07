// Tests decision rules.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { iterationDecision, legacyGateNames, legacyPublicationDecision, repeatedFailures, twinPromotionDecision } from "../modules/decision-rules/index.ts";

test("GoRules permits a passing final round and stops retry at the limit", async () => {
  const input = { passed: false, iteration: 1, maxIterations: 3, repeatedRounds: 1, stagnationWindow: 2 };
  assert.equal(await iterationDecision(input), "retry");
  assert.equal(await iterationDecision({ ...input, iteration: 3 }), "exhausted");
  assert.equal(await iterationDecision({ ...input, iteration: 3, passed: true }), "passed");
});

test("GoRules distinguishes consecutive unchanged failures from a changing failure set", async () => {
  const input = { passed: false, iteration: 2, maxIterations: 3, stagnationWindow: 2 };
  const first = repeatedFailures(["b", "a"], undefined);
  const same = repeatedFailures(["a", "b"], first);
  const changed = repeatedFailures(["a", "c"], same);
  assert.equal(await iterationDecision({ ...input, repeatedRounds: same.rounds }), "stagnated");
  assert.equal(await iterationDecision({ ...input, repeatedRounds: changed.rounds }), "retry");
  assert.equal(await iterationDecision({ ...input, repeatedRounds: same.rounds, stagnationWindow: 0 }), "retry");
});

test("GoRules requires every original twin parity gate before promotion", async () => {
  const verdict = { fhir: true, roles: true, database: true, browser: true };
  assert.equal(await twinPromotionDecision(verdict), true);
  for (const gate of Object.keys(verdict)) assert.equal(await twinPromotionDecision({ ...verdict, [gate]: false }), false);
});

test("GoRules blocks publication with missing units or incomplete enterprise gate metrics", async () => {
  const passing = Object.fromEntries(legacyGateNames.map(gate => [gate, "passed"]));
  assert.equal((await legacyPublicationDecision(2, 2, passing)).allow, true);
  assert.equal((await legacyPublicationDecision(2, 2, passing, 1)).allow, false);
  for (const [planned, ready] of [[2, 1], [2, 3], [0, 0]] as const)
    assert.equal((await legacyPublicationDecision(planned, ready, passing)).allow, false);
  for (const gate of legacyGateNames) {
    assert.deepEqual(await legacyPublicationDecision(2, 2, { ...passing, [gate]: undefined }),
      { allow: false, missing: [gate], failed: [] });
    assert.deepEqual(await legacyPublicationDecision(2, 2, { ...passing, [gate]: "failed" }),
      { allow: false, missing: [], failed: [gate] });
  }
});

test("GoRules permits only parity-pending publication and still requires every static gate", async () => {
  const passing = Object.fromEntries(legacyGateNames.filter(gate => gate !== "deployment" &&
    gate !== "runtime-evidence-integrity").map(gate => [gate, "passed"]));
  const verdict = await legacyPublicationDecision(2, 2, passing, 0, 0, "source-only");
  assert.equal(verdict.allow, false);
  assert.equal(verdict.allowParityPending, true);
  for (const gate of Object.keys(passing))
    assert.equal((await legacyPublicationDecision(2, 2, { ...passing, [gate]: "failed" }, 0, 0, "source-only")).allowParityPending, false);
  assert.equal((await legacyPublicationDecision(2, 2, passing, 1, 0, "source-only")).allowParityPending, false);
});
