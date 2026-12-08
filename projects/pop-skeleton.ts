// Implements pop skeleton.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

/** Check Skeleton Source. */
export function checkSkeletonSource(legacy: string, salvage: string, level: Buffer) {
  const fixture = path.join(legacy, "01 POP Source");
  const misc = readFileSync(path.join(fixture, "Source/MISC.S"), "utf8").split("* Bones rise")[1]!;
  assert.match(misc, /skelscrn = 1\s+skelx = 5\s+skely = 1\s+skeltrig = 2\s+skelprog = 2/);
  assert.equal(level[15]! & 31, 21);
  assert.equal(level[5 * 30 + 8]! & 31, 15);
  const link = level[720 + 5 * 30 + 8]!;
  assert.equal(level[1440 + link], 0xd7);
  assert.equal(level[1696 + link], 0x20);
  assert.equal(level[5 * 30 + 23]! & 31, 16);
  const source = readFileSync(path.join(fixture, "Images/IMG.CHTAB4.SKEL"));
  const rows = z.record(z.string(), z.string()).parse(JSON.parse(
    readFileSync(path.join(salvage, "skeleton-art/hgr.json"), "utf8"),
  ));
  assert.equal(Object.keys(rows).length, source[0]);
  for (let index = 1; index <= source[0]!; index++) {
    const offset = source.readUInt16LE(2 * index - 1) - 0x6000;
    const width = source[offset]!, height = source[offset + 1]!;
    const expected = Buffer.concat(Array.from({ length: height }, (_, y) => {
      const start = offset + 2 + (height - y - 1) * width;
      return source.subarray(start, start + width);
    })).toString("base64");
    assert.equal(rows[`CHTAB4.SKEL-${index}`], expected, `skeleton packed frame ${index}`);
  }
}

const noSkeleton = { skeletonRaised: false, guardId: 0, guardAlive: false };
const raised = { skeletonRaised: true, guardId: 4, guardAlive: true, guardStrength: 3, guardSword: 2, hudGuardLit: 0 };
const position = (room: number, block: number) => ({ op: "position", args: { level: 3, room, block }, expect: { level: 3, room } });
const step = (ticks: number, expect: Record<string, number | string | boolean>, keys: string[] = []) =>
  ({ op: "step", args: { ticks, keys }, expect });
const load = { op: "load", args: 3, expect: { level: 3 } };
const open = [load, position(6, 8), step(44, { exitOpen: true })];

/** Defines skeleton Probes. */
export const skeletonProbes = [
  { id: "L3:requires-stairs-and-trigger-column", steps: [
    load, position(1, 12), step(1, { ...noSkeleton, exitOpen: false }),
    ...open, position(1, 19), step(1, { ...noSkeleton, exitOpen: true }),
  ] },
  { id: "L3:arise-original-art-and-hidden-meter", steps: [
    ...open, position(1, 12),
    step(1, { ...raised, guardCombatFrame: 177, guardArt: "CHTAB4.SKEL-25", guardRoom: 1 }),
    step(1, { ...raised, guardCombatFrame: 177, guardArt: "CHTAB4.SKEL-25" }),
    step(1, { ...raised, guardCombatFrame: 178, guardArt: "CHTAB4.SKEL-26" }),
    step(1, { ...raised, guardCombatFrame: 166, guardArt: "CHTAB4.SKEL-16" }),
    step(1, { ...raised, guardCombatFrame: 158, guardArt: "CHTAB4.SKEL-8" }),
  ] },
  { id: "L3:sword-recoil-without-strength-loss-and-persistent-rise", steps: [
    ...open, position(1, 12), step(1, { ...raised, guardCombatFrame: 177 }),
    step(41, { ...raised, playerHits: 1, guardHits: 1, guardCombatFrame: 172 }, ["Shift"]),
    position(6, 3), step(1, { skeletonRaised: true, guardId: 4, guardRoom: 1 }),
    position(1, 12), step(1, { ...raised, guardRoom: 1, playerHits: 1 }),
  ] },
];
