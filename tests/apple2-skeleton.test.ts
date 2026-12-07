// Tests apple2 skeleton.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldRaiseSkeleton, skeletonEncounter, skeletonId } from "../playbooks/apple2/skeleton.mjs";
import { stabStrength } from "../playbooks/apple2/guards-and-combat.mjs";
import { visibleOpponentStrength } from "../playbooks/apple2/hud.mjs";

test("BONESRISE requires the open exit, an empty opponent slot and the original bones tile", () => {
  const state = { level: 3, room: 1, column: 2, exitOpen: true, opponentActive: false, tile: 21 };
  assert.equal(shouldRaiseSkeleton(state), true);
  assert.equal(shouldRaiseSkeleton({ ...state, column: 3 }), true);
  for (const other of [{ level: 2 }, { room: 2 }, { column: 1 }, { column: 4 },
    { exitOpen: false }, { opponentActive: true }, { tile: skeletonEncounter.floor }]) {
    assert.equal(shouldRaiseSkeleton({ ...state, ...other }), false);
  }
});

test("an armed skeleton takes a sword recoil without losing its hidden strength", () => {
  assert.equal(stabStrength({ strength: skeletonEncounter.strength, sword: skeletonEncounter.sword, skeleton: true }), 3);
  assert.equal(visibleOpponentStrength(skeletonEncounter.strength, skeletonId, skeletonEncounter.level), 0);
});
