// Tests apple2 chompers.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  advanceChomper, chomperFrame, chomperHits, chomperSmeared, smearChomper, triggerChomperRow,
} from "../playbooks/apple2/chompers.mjs";

test("SUBS seeds eligible jaws left to right with a three-tick offset", () => {
  assert.deepEqual(triggerChomperRow([0, 2, 0, 6, 134, 0]), [15, null, 12, 9, 134, 13]);
});

test("MOVER wraps, closes on phase two and purges inactive jaws when retracted", () => {
  assert.deepEqual(advanceChomper(15, true, true), { state: 1, active: true, clash: false });
  assert.deepEqual(advanceChomper(1, false, true), { state: 2, active: true, clash: true });
  assert.deepEqual(advanceChomper(5, false, true), { state: 6, active: false, clash: false });
  assert.deepEqual(advanceChomper(5, true, true), { state: 6, active: true, clash: false });
  assert.deepEqual(advanceChomper(5, true, false), { state: 6, active: false, clash: false });
  assert.deepEqual(advanceChomper(133, true, false), { state: 134, active: true, clash: false });
  assert.deepEqual(advanceChomper(133, false, false), { state: 134, active: false, clash: false });
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 15, 130, 143].map(chomperFrame), [3, 2, 0, 1, 4, 3, 3, 3, 0, 3]);
});

test("COLL requires overlap on closing, with GETEDGES thin-frame insets", () => {
  assert.equal(chomperHits(2, 100, 98, 104, false), true);
  assert.equal(chomperHits(130, 100, 98, 104, false), true);
  assert.equal(chomperHits(2, 100, 97, 100, false), false);
  assert.equal(chomperHits(2, 100, 102, 110, false), false);
  assert.equal(chomperHits(2, 100, 96, 103, true), false);
  assert.equal(chomperHits(2, 100, 96, 104, true), true);
  for (const phase of [0, 1, 3, 4, 5, 6, 15]) assert.equal(chomperHits(phase, 100, 95, 105, false), false);
  assert.equal(smearChomper(2), 130);
  assert.equal(chomperSmeared(smearChomper(2)), true);
});
