// Tests apple2 guards and combat.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import {
  combatContacts, enemyAlert, guardIntent, guardRecovery, guardStrength, nextCombatByte, shouldDrawSword,
  stabStrength, swordContact, swordDistance,
} from "../playbooks/apple2/guards-and-combat.mjs";

const kid = { x: 100, row: 0, room: 2, facing: "right" as const, alive: true, sword: 2, frameRef: 154, column: 2 };
const guard = { ...kid, x: 113, facing: "left" as const, column: 3 };
const neutral = {
  alert: 2, distance: 24, skill: 1, sword: 2, frame: 171, opponentSword: 2, opponentFrame: 171,
  opponentAction: 1, sameFacing: false, refract: 0, justBlocked: 0, patience: 0, roomAheadSolid: true,
  heard: false, playerAlive: true,
};

test("AUTO.S guard strength, skill probabilities and GRAFIX.S random-byte sequence", () => {
  assert.equal(guardStrength(7, 1), 4);
  assert.equal(guardStrength(2, 4), 4);
  assert.equal(guardRecovery(1), 20);
  assert.equal(nextCombatByte(nextCombatByte(0)), 138);
  assert.equal(guardIntent(neutral, () => 99), "strike");
  assert.equal(guardIntent(neutral, () => 100), "wait");
  assert.equal(guardIntent({ ...neutral, opponentFrame: 153 }, () => 149), "block");
  assert.equal(guardIntent({ ...neutral, opponentFrame: 153, justBlocked: 4, refract: 1 }, () => 75), "wait");
  assert.equal(guardIntent({ ...neutral, opponentSword: 0 }, () => 255), "strike");
  assert.equal(guardIntent({ ...neutral, distance: 38, opponentFrame: 8 }, () => 255), "strike");
  assert.equal(guardIntent({ ...neutral, distance: 60, roomAheadSolid: false }, () => 255), "retreat");
});

test("MISC.S separates line of sight from a clear fight and CTRL.S requires a sword", () => {
  const alert = (type: number, state?: number) =>
    enemyAlert(kid, { ...guard, column: 4 }, column => column === 3 ? { type, state } : { type: 1 }, type => type === 0);
  assert.equal(alert(20), 0);
  assert.equal(alert(0), 1);
  assert.equal(alert(4, 111), 1);
  assert.equal(alert(4, 112), 2);
  assert.equal(alert(1), 2);
  assert.equal(shouldDrawSword(26, 2, { hasSword: false, offGuard: false, actionHeld: true }), false);
  assert.equal(shouldDrawSword(26, 2, { hasSword: true, offGuard: true, actionHeld: false }), false);
  assert.equal(shouldDrawSword(26, 2, { hasSword: true, offGuard: true, actionHeld: true }), true);
});

test("AUTO.S checks parry frames, full extension, distance and the player-wins tie", () => {
  assert.equal(swordDistance(kid, guard), 26);
  assert.equal(swordContact({ ...kid, frameRef: 153 }, guard), "none");
  assert.equal(swordContact({ ...kid, frameRef: 153 }, { ...guard, frameRef: 150 }), "block");
  assert.equal(swordContact(kid, { ...guard, x: 116 }), "none");
  assert.equal(swordContact(kid, { ...guard, row: 1 }), "none");
  assert.deepEqual(combatContacts(kid, guard), { playerStrike: "hit", guardStrike: "none" });
  assert.equal(stabStrength({ strength: 3, sword: 2 }), 2);
  assert.equal(stabStrength({ strength: 3, sword: 0 }), 0);
  assert.equal(stabStrength({ strength: 1, sword: 2 }), 0);
  assert.equal(stabStrength({ strength: 3, sword: 2, skeleton: true }), 3);
});
