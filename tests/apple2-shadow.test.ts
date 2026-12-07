// Tests apple2 shadow.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { breaksMirror, linkedShadowDeath, mirror, phantomBridge, thiefCommand } from "../playbooks/apple2/shadow.mjs";

test("COLL permits only the Kid's leftward running-jump poses through an intact mirror", () => {
  const state = { ...mirror, frame: 39, facing: "left", state: 0, id: 0 };
  assert.equal(breaksMirror(state), true);
  assert.equal(breaksMirror({ ...state, frame: 43 }), true);
  for (const change of [{ frame: 38 }, { frame: 44 }, { facing: "right" }, { id: 1 }, { tile: 1 }, { state: 86 }])
    assert.equal(breaksMirror({ ...state, ...change }), false);
});

test("AUTO's thief playback holds each source command to the next frame boundary", () => {
  const frames = [0, 1, 13, 14, 17, 18, 28, 29, 44, 45, 48, 49, 254, 255];
  assert.deepEqual(frames.map(thiefCommand),
    ["center", "forward", "forward", "center", "center", "press", "press", "release", "release", "back", "back", "forward", "forward", "end"]);
});

test("only reunited Level 12 creates its phantom floor, and only the Kid and Shadow share death", () => {
  const bridge = { level: 12, room: 13, column: 6, row: 0, mergeTimer: -1, space: true };
  assert.equal(phantomBridge(bridge), true);
  assert.equal(phantomBridge({ ...bridge, room: 2, column: 0 }), true);
  for (const change of [{ column: 5 }, { row: 1 }, { space: false }, { mergeTimer: 0 }, { level: 11 }])
    assert.equal(phantomBridge({ ...bridge, ...change }), false);
  const death = { level: 12, id: 0, alive: true, opponentId: 1, opponentAlive: false };
  assert.equal(linkedShadowDeath(death), true);
  assert.equal(linkedShadowDeath({ ...death, id: 1, opponentId: 0 }), true);
  assert.equal(linkedShadowDeath({ ...death, level: 6 }), false);
  assert.equal(linkedShadowDeath({ ...death, opponentId: 4 }), false);
});
