// Tests apple2 objects.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { advanceFallingFloor, advanceLooseTile, fallingFloor, triggerLooseFloor } from "../playbooks/apple2/loose-floors.mjs";
import { applyPotion, fallVelocity, initialPotionState, potionEffectId, tickWeightlessness } from "../playbooks/apple2/potions.mjs";

test("loose floors detach at state ten only when not required", () => {
  assert.equal(triggerLooseFloor(0x2b, 0), 0);
  assert.equal(triggerLooseFloor(0x0b, 128), 1);
  assert.equal(triggerLooseFloor(0x0b, 4), 4);
  assert.deepEqual(advanceLooseTile(131), { state: 0, detached: false });
  let state = triggerLooseFloor(0x0b, 0);
  for (let tick = 0; tick < 8; tick++) {
    const next = advanceLooseTile(state);
    assert.equal(next.detached, false);
    state = next.state;
  }
  assert.deepEqual(advanceLooseTile(state), { state: 0, detached: true });
});

test("a detached floor moves through space and triggers the plate it shatters on", () => {
  let floor = fallingFloor(7, 0, 4);
  const tileType = (_room: number, row: number) => row === 2 ? 6 : 0;
  const below = () => 6;
  for (let tick = 0; tick < 8; tick++) {
    const next = advanceFallingFloor(floor, tileType, below);
    assert.equal(next.impact, undefined);
    floor = next.floor!;
  }
  const impact = advanceFallingFloor(floor, tileType, below);
  assert.deepEqual(impact.impact, { room: 7, row: 2, column: 4, type: 6, plate: true, rubble: true });
  assert.equal(impact.floor!.y, 188);
  assert.equal(impact.floor!.velocity, -1);
  assert.equal(advanceFallingFloor(impact.floor!, tileType, below).floor, null);
});

test("a falling floor knocks out another loose tile and wraps into the linked room", () => {
  const contact = advanceFallingFloor({ room: 7, row: 2, column: 4, y: 186, velocity: 27 }, () => 11, () => 6);
  assert.deepEqual(contact.broken, { room: 7, row: 2, column: 4, type: 11 });
  assert.deepEqual(contact.floor, { room: 6, row: 0, column: 4, y: 24, velocity: 15 });
  assert.deepEqual(contact.extra, { ...contact.floor, y: 30 });
});

test("flask animation bits do not alter the five source effects", () => {
  const player = { strength: 2, maxStrength: 3, inverted: false };
  assert.deepEqual([1, 2, 3, 4, 5].map(modifier =>
    applyPotion(potionEffectId(initialPotionState(modifier) | 7), player)), [
    { strength: 3 }, { strength: 4, maxStrength: 4 }, { weightless: 200, vibes: 3 },
    { inverted: true }, { strength: 1 },
  ]);
  assert.deepEqual(applyPotion(0, player), {});
  assert.deepEqual(applyPotion(2, { ...player, maxStrength: 10 }), { strength: 10, maxStrength: 10 });
  assert.deepEqual(applyPotion(4, { ...player, inverted: true }), { inverted: false });
  assert.deepEqual(applyPotion(5, { ...player, strength: 1 }), { strength: 0 });
});

test("weightlessness follows the 200-tick timer and returns to normal gravity on expiration", () => {
  let state = { weightless: 200, vibes: 3 };
  for (let tick = 1; tick <= 200; tick++) {
    state = tickWeightlessness(state.weightless, state.vibes);
    assert.equal(state.weightless, 200 - tick);
    if (tick === 185) assert.equal(state.vibes, 255);
    if (tick === 186) assert.equal(state.vibes, 0);
    if (tick === 187) assert.equal(state.vibes, 255);
  }
  assert.deepEqual(state, { weightless: 0, vibes: 0 });
  assert.equal(fallVelocity(0, 1), 1);
  assert.equal(fallVelocity(31, 1), 4);
  assert.equal(fallVelocity(31, 0), 33);
});
