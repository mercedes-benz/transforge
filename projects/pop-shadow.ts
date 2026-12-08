// Implements pop shadow.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Check Shadow Source. */
export function checkShadowSource(legacy: string, levels: Buffer[]) {
  const source = (name: string) => readFileSync(path.join(legacy, "01 POP Source", "Source", name), "utf8");
  const auto = source("AUTO.S");
  assert.match(auto, /flaskscrn = 24\s+flaskx = 3\s+flasky = 0/);
  assert.match(auto, /ShadProg5\s+db 0,Ctr\s+db 1,Fwd\s+db 14,Ctr\s+db 18,Press\s+db 29,Release\s+db 45,Back\s+db 49,Fwd/);
  assert.match(auto, /Shad6a\s+lda KidPosn\s+cmp #43\s+bne \]rts\s+lda KidX\s+cmp #\$80\s+bcs \]rts\s+jsr DoPress/);
  assert.match(source("COLL.S"), /:mirror\s+lda CharID\s+bne :c1[^\n]*\s+lda CharPosn\s+cmp #39\s+bcc :c1\s+cmp #44/);
  assert.match(source("GAMEBG.S"), /DRAWSHAD\s+jmp DrawEored/);
  assert.match(auto, /lda #42\s+sta mergetimer/);
  const tile = (level: number, room: number, block: number) => levels[level - 1]![(room - 1) * 30 + block]! & 31;
  assert.equal(tile(4, 4, 4), 1);
  assert.equal(tile(4, 4, 17), 15);
  assert.equal(tile(4, 24, 12), 16);
  assert.equal(tile(5, 24, 1), 4);
  assert.equal(tile(5, 24, 3), 10);
  assert.equal(tile(5, 24, 16), 15);
  assert.equal(tile(6, 1, 11), 6);
  const plungeLink = levels[5]![720 + 11]!;
  assert.equal(levels[5]![1440 + plungeLink], 0xac);
  assert.equal(levels[5]![1696 + plungeLink], 0);
  assert.equal(tile(12, 15, 1), 22);
  assert.equal(levels[11]![1952 + 14 * 4 + 3], 18);
}

const load = (level: number) => ({ op: "load", args: level, expect: { level } });
const position = (level: number, room: number, block: number) => ({ op: "position", args: { level, room, block }, expect: { level, room } });
const step = (ticks: number, expect: Record<string, number | string | boolean>, keys: string[] = []) =>
  ({ op: "step", args: { ticks, keys }, expect });

/** Defines shadow Probes. */
export const shadowProbes = [
  { id: "L5:thief-waits-for-gate-and-steals-flask", steps: [
    load(5), position(5, 24, 16),
    step(1, { gateState1: 0, shadowPresent: true, shadowStolePotion: false, hudGuardLit: 0 }),
    step(40, { shadowStolePotion: true, consumedPotions: 0, strength: 3 }),
    step(80, { shadowStolePotion: true, shadowPresent: false }),
  ] },
  { id: "L6:shadow-waits-then-presses-plunge-plate", steps: [
    load(6), position(6, 1, 17),
    step(12, { shadowPhase: "plunge", shadowPresent: true, shadowRoom: 1, shadowX: 81, hudGuardLit: 0 }),
    position(6, 1, 9), step(23, { shadowX: 81 }, ["ArrowLeft"]),
    step(12, { shadowX: 81, plateTimer11: 1 }, ["ArrowLeft", "ArrowUp"]),
    step(1, { shadowPresent: true, shadowFrame: 121, plateTimer11: 1 }, ["ArrowLeft", "ArrowUp"]),
    step(6, { shadowPresent: true, shadowX: 92, plateTimer11: 5, audioCues: "PlateDown" }, ["ArrowLeft", "ArrowUp"]),
    step(6, { level: 7, room: 1, shadowPresent: false }, ["ArrowLeft", "ArrowUp"]),
  ] },
  { id: "L12:shadow-and-kid-share-death", steps: [
    load(12), position(12, 18, 0), position(12, 15, 3),
    step(65, { shadowPhase: "battle", playerAlive: false, strength: 0, shadowStrength: 0, hudGuardLit: 0 }),
  ] },
  { id: "L12:sword-removal-duel-reunion-and-bridge", steps: [
    load(12), position(12, 15, 7), step(3, { shadowPresent: false }),
    { op: "cut", args: "down", expect: { room: 18 } }, step(2, { shadowPresent: false }),
    position(12, 15, 7),
    step(3, { shadowPhase: "hold", shadowPresent: true, shadowRoom: 15, shadowX: 81, shadowStrength: 4, hudGuardLit: 4 }),
    position(12, 15, 2),
    step(32, { shadowPhase: "battle", playerAlive: true, playerSword: 2, shadowSword: 2, hudGuardLit: 4 }),
    step(13, { playerAlive: true, playerSword: 0, shadowSword: 0 }, ["ArrowDown"]),
    step(19, { playerAlive: true }, ["ArrowLeft"]),
    step(10, { shadowPhase: "merged", shadowPresent: false, strength: 4, maxStrength: 4, hudGuardLit: 0 }),
    step(45, { shadowMergeTimer: -1, shadowBridgeTiles: 0 }),
    position(12, 13, 6), step(1, { shadowBridgeTiles: 1, playerAlive: true, y: 55 }, ["ArrowRight"]),
  ] },
  { id: "L4:open-exit-then-shatter-with-running-jump", steps: [
    load(4), position(4, 4, 17), step(1, { mirrorState: "absent" }),
    step(44, { exitOpen: true, mirrorState: "intact", shadowPresent: false }),
    position(4, 4, 9), step(13, { mirrorState: "intact", strength: 3 }, ["ArrowLeft"]),
    step(10, { room: 4, mirrorState: "broken", shadowPresent: true, strength: 1, hudGuardLit: 0 }, ["ArrowLeft", "ArrowUp"]),
  ] },
];
