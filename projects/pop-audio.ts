// Implements pop audio.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { salvageOutputSchema } from "../src/checks/schemas.ts";

const splat = [[1000, 3]];
const flash = [[500, 15], [100, 25], [500, 15], [100, 25]];
const clash = [[15, 50]];
const operands = {
  PlateDown: [[70, 4]], PlateUp: [[90, 4]], GateDown: [[70, 4]],
  SpecialKey1: clash, SpecialKey2: [[40, 50]], Splat: splat, MirrorCrack: splat,
  LooseCrash: splat, GotKey: flash, Footstep: [[35, 3]], RaisingExit: [[40, 6]],
  RaisingGate: [[20, 2]], LoweringGate: [[7, 8]], SmackWall: splat, Impaled: splat,
  GateSlam: splat, FlashMsg: flash, SwordClash1: clash, SwordClash2: clash, JawsClash: [[10, 50]],
};

/** Check Speaker Bank. */
export function checkSpeakerBank(legacy: string, salvage: string) {
  const source = path.join(legacy, "01 POP Source/Source");
  const names = readFileSync(path.join(source, "SOUNDNAMES.S"), "utf8");
  const ids = Object.keys(operands);
  const declared = [...names.split("* game music")[0]!.matchAll(/^(\w+)\s*=\s*(\d+)\s*$/gm)];
  assert.deepEqual(declared.map(([, id, index]) => [id, Number(index)]), ids.map((id, index) => [id, index]));
  const bank = salvageOutputSchema("events").parse(JSON.parse(readFileSync(path.join(salvage, "sound.json"), "utf8")));
  if (!("events" in bank)) throw new Error("Source speaker bank was skipped.");
  assert.deepEqual(bank.events.map(event => event.id).sort(), ids.sort());
  for (const event of bank.events) {
    const notes = operands[event.id as keyof typeof operands];
    assert.equal(event.notes.length, notes.length, event.id);
    for (const [index, [pitch, toggles]] of notes.entries()) {
      const loops = Math.max(1, pitch! >> 8);
      const samples = (pitch! & 255) || 256;
      const interval = loops * (9 * samples + 10) + 12;
      const hz = 1_023_000 / (2 * interval);
      const note = event.notes[index]!;
      assert.ok(note.pitchHz !== null && Math.abs(note.pitchHz - hz) < 0.01, `${event.id} note ${index} pitch`);
      assert.equal(note.durationTicks, Math.max(1, Math.round(toggles! * interval / 1023)), `${event.id} note ${index} duration`);
    }
  }
}
