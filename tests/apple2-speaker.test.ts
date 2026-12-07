// Tests apple2 speaker.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSpeaker, enqueueSpeaker } from "../playbooks/apple2/speaker.mjs";

test("SOUND queues only 32 effects, reads newest first, and empties each tick", () => {
  const bank = Array.from({ length: 32 }, (_, index) => ({ id: String(index), notes: [] }));
  const speaker = createSpeaker(() => { throw new Error("Audio must not initialize before a gesture"); }, bank);
  const queue: string[] = [];
  for (let index = 0; index <= 32; index++) enqueueSpeaker(queue, String(index));
  assert.deepEqual(speaker.flush(queue), { cues: bank.map(effect => effect.id).reverse(), scheduled: 0 });
  assert.deepEqual(queue, []);
});

test("speaker unlock schedules the original notes in milliseconds, with rests and no pre-gesture backlog", async () => {
  const scheduled: [string, number, number][] = [];
  const context = {
    state: "suspended", currentTime: 4, destination: { connect() {}, disconnect() {} },
    async resume() { this.state = "running"; },
    createGain: () => ({ gain: { value: 0 }, connect() {}, disconnect() {} }),
    createOscillator: () => ({
      type: "", frequency: { value: 0 }, onended: null, connect() {}, disconnect() {},
      start(time: number) { scheduled.push([this.type, this.frequency.value, Math.round(time * 1000)]); },
      stop(time: number) { scheduled.push(["stop", 0, Math.round(time * 1000)]); },
    }),
  };
  const speaker = createSpeaker(() => context, [
    { id: "key", notes: [{ pitchHz: 100, durationTicks: 5 }, { pitchHz: null, durationTicks: 2 },
      { pitchHz: 200, durationTicks: 8 }] },
    { id: "step", notes: [{ pitchHz: 300, durationTicks: 3 }] },
  ]);
  assert.equal(speaker.flush(["step"]).scheduled, 0);
  assert.equal(await speaker.unlock(), true);
  assert.deepEqual(speaker.flush(["step", "key"]), { cues: ["key", "step"], scheduled: 3 });
  assert.deepEqual(scheduled, [["square", 100, 4000], ["stop", 0, 4005], ["square", 200, 4007],
    ["stop", 0, 4015], ["square", 300, 4015], ["stop", 0, 4018]]);
  speaker.toggle();
  assert.deepEqual(speaker.flush(["key"]), { cues: ["key"], scheduled: 0 });
});
