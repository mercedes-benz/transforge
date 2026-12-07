// Tests apple2 hud.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceHud, hudLayers, hudMessage, paintHud, remainingTime, startHud, strengthLayers, visibleOpponentStrength } from "../playbooks/apple2/hud.mjs";

test("SPECIALK and TOPCTRL count gameplay frames, keep time across level starts, and pause on death", () => {
  const living = { level: 1, alive: true, frame: 15 };
  let hud = startHud(1);
  for (let frame = 1; frame <= 726; frame++) {
    hud = advanceHud(hud, living);
    if (frame === 2) assert.equal(hudMessage(hud, 1, true), "");
    if (frame === 3) assert.equal(hudMessage(hud, 1, true), "Level 1");
    if (frame === 23) assert.equal(hudMessage(hud, 1, true), "60 minutes left");
  }
  assert.equal(startHud(2, hud, true).elapsed, 726);
  for (let tick = 1; tick <= 5; tick++) {
    hud = advanceHud(hud, { level: 1, alive: false, frame: 185 });
    assert.equal(hud.elapsed, 726);
    assert.equal(hudMessage(hud, 1, false), tick === 5 ? "Press button to continue" : "");
  }
  assert.deepEqual([1, 725, 726, 42776, 42787, 42788, 43483, 43495].map(remainingTime), [
    { minutes: 60, seconds: 0 }, { minutes: 60, seconds: 0 }, { minutes: 59, seconds: 0 },
    { minutes: 1, seconds: 60 }, { minutes: 1, seconds: 60 }, { minutes: 1, seconds: 59 },
    { minutes: 1, seconds: 2 }, { minutes: 1, seconds: 1 },
  ]);
});

test("GAMEBG lays out packed player triangles, mirrored opponents and original message glyphs", () => {
  assert.deepEqual(strengthLayers(4, 5, 0).map(({ image, x, shift }) => [image, x, shift]),
    [[0x8b, 0, 0], [0x88, 3, 3], [0x8c, 4, 4]]);
  assert.deepEqual(strengthLayers(1, 3, 0).map(layer => layer.mask), ["and", "and", "and"]);
  assert.deepEqual(strengthLayers(2, 3, 1, true).map(({ image, x, mirror }) => [image, x, mirror]),
    [[0x89, 39, true], [0x88, 38, true], [0x8c, 37, true]]);
  assert.equal(visibleOpponentStrength(3, 4, 6), 0);
  assert.equal(visibleOpponentStrength(3, 1, 12), 3);
  const layers = hudLayers({ ...startHud(1), display: true, timer: 17 },
    { level: 1, alive: true, row: 1, column: 1, action: 1, strength: 0, maxStrength: 0, guardStrength: 0 });
  assert.deepEqual(layers.map(({ image, x, y }) => [image, x, y]),
    [[0x7b, 15, 90], [0x7a, 16, 85], [0x71, 23, 85]]);
  const packed = new Uint8Array(40 * 192);
  paintHud(packed, strengthLayers(2, 2, 0, true), id => id.endsWith("-9") ? [Uint8Array.of(0x8a, 0x80)] : []);
  assert.deepEqual([...packed.slice(-3)], [0x80, 0x80, 0x0a]);
});
