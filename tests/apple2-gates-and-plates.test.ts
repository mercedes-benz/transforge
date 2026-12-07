// Tests apple2 gates and plates.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceGate, advancePlateTimer, gateClearance, gateInitialState, plateInitialTimer, pressPlateTimer, triggerGate,
} from "../playbooks/apple2/gates-and-plates.mjs";

test("FRAMEADV GETINITOBJ and COLL gatebarr use encoded gate position", () => {
  assert.equal(gateInitialState(1), 188);
  assert.equal(gateInitialState(2), 0);
  assert.equal(gateClearance(188), 53);
  assert.equal(gateClearance(187), 52);
});

test("MOVER PUSHPP refreshes temporary timers, leaves permanent plates down", () => {
  assert.equal(plateInitialTimer(0xa0), 0);
  assert.equal(plateInitialTimer(0xbf), 31);
  assert.equal(pressPlateTimer(0), 5);
  assert.equal(pressPlateTimer(3), 5);
  assert.equal(pressPlateTimer(31), null);
  assert.equal([1, 2, 3, 4].reduce(timer => advancePlateTimer(timer), 5), 1);
});

test("MOVER TRIGGATE and ANIMGATE raise, pause, and lower", () => {
  assert.deepEqual(triggerGate(0, "raise"), { state: 0, mode: 1 });
  assert.deepEqual(advanceGate(0, 1), { state: 4, mode: 1 });
  assert.deepEqual(advanceGate(184, 1), { state: 238, mode: 0 });
  assert.deepEqual(triggerGate(200, "raise"), { state: 238, mode: null });
  assert.equal(Array.from({ length: 50 }).reduce<number>(state => advanceGate(state, 0).state, 238), 188);
  assert.deepEqual(advanceGate(1, 0), { state: 0, mode: null });
  assert.deepEqual(triggerGate(188, "lower"), { state: 188, mode: 3 });
  assert.deepEqual(advanceGate(188, 3), { state: 148, mode: 4 });
  assert.deepEqual(advanceGate(60, 4), { state: 0, mode: 5 });
  assert.deepEqual(advanceGate(0, 5), { state: 0, mode: null });
});

test("MOVER MAKERUBBLE raises then jams a gate, or jams it immediately at the top", () => {
  assert.deepEqual(triggerGate(0, "jam"), { state: 0, mode: 2 });
  assert.deepEqual(advanceGate(184, 2), { state: 255, mode: null });
  assert.deepEqual(triggerGate(188, "jam"), { state: 255, mode: null });
  assert.deepEqual(triggerGate(255, "raise"), { state: 255, mode: null });
  assert.deepEqual(triggerGate(255, "lower"), { state: 255, mode: 3 });
});
