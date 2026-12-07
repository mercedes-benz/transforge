// Tests apple2 level exits.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";
import { cutDown, fallGrab, findStair, turnStart, updatePress } from "../playbooks/apple2/level-exits.mjs";

test("the source input latch preserves unhandled presses and rearms used presses on release", () => {
  assert.equal(updatePress(0, false), 0);
  assert.equal(updatePress(0, true), -1);
  assert.equal(updatePress(-1, false), -1);
  assert.equal(updatePress(1, true), 1);
  assert.equal(updatePress(1, false), 0);
});

test("the source stair lookup stops at the first exit and requires its opening threshold", () => {
  const columns = [5, 4, 6];
  const threshold = 30 * 4;
  const tiles = [{ type: 1, state: 0 }, { type: 16, state: threshold - 1 }, { type: 16, state: 172 }];
  const lookup = (column: number) => tiles[columns.indexOf(column)]!;
  assert.equal(findStair(columns, lookup), undefined);
  tiles[1]!.state = threshold;
  assert.equal(findStair(columns, lookup), 4);
  tiles[0] = { type: 16, state: threshold };
  assert.equal(findStair(columns, lookup), 5);
});

test("Level 7 wraps its start coordinates before its first visible frame", () => {
  const spawn = turnStart(22, 0xff);
  assert.deepEqual(spawn, { x: 100, y: 181, row: 2, facing: "right" });
  assert.deepEqual(cutDown(spawn), { y: -8, row: -1 });
});

test("source fall grabs require a held action button, a reachable ledge, and speed below 32", () => {
  const tile = (row: number, column: number) => ({ type: row === 0 && [0, 1].includes(column) ? 1 : 0, state: 0 });
  const approach = { x: 89, y: 112, row: 1, vy: 27, facing: "left", footOffset: -2, button: true, alive: true } as const;
  assert.deepEqual(fallGrab(approach, tile), { x: 91, y: 118 });
  assert.equal(fallGrab({ ...approach, button: false }, tile), undefined);
  assert.equal(fallGrab({ ...approach, facing: "right" }, tile), undefined);
  assert.equal(fallGrab({ ...approach, y: 85 }, tile), undefined);
  assert.equal(fallGrab({ ...approach, vy: 32 }, tile), undefined);
});
