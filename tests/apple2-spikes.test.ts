// Tests apple2 spikes.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceSpike, spikeImages, spikeImpales, spikeLandingColumn, spikeStatus, triggerSpike } from "../playbooks/apple2/spikes.mjs";

test("MOVER spike transition queues, extends, refreshes, retracts, and preserves the jam", () => {
  assert.deepEqual(triggerSpike(0), { state: 0, start: true });
  assert.deepEqual(triggerSpike(3), { state: 3, start: false });
  assert.deepEqual(triggerSpike(7), { state: 7, start: false });
  assert.deepEqual(triggerSpike(128 + 3), { state: 128 + 15, start: false });
  assert.deepEqual(triggerSpike(255), { state: 255, start: false });
  const states = [0];
  for (let tick = 0; tick < 23; tick++) states.push(advanceSpike(states.at(-1)!));
  assert.deepEqual(states, [0, 1, 2, 3, 4, 143, 142, 141, 140, 139, 138, 137, 136, 135,
    134, 133, 132, 131, 130, 129, 6, 7, 8, 0]);
  assert.equal(advanceSpike(255), 255);
  assert.deepEqual([0, 1, 2, 3, 4, 143, 6, 7, 8, 255].map(spikeImages), [
    [0, 0], [0x22, 0x23], [0x24, 0x25], [0x26, 0x27], [0x28, 0x29],
    [0x2a, 0x2b], [0x28, 0x29], [0x24, 0x25], [0x22, 0x23], [0x2a, 0x2b],
  ]);
});

test("CTRL requires springing spikes for running and any lethal spikes on landing", () => {
  for (const state of [0, 6, 7, 8, 255]) {
    assert.equal(spikeStatus(state), "safe");
    assert.equal(spikeImpales(state, 7), false);
    assert.equal(spikeImpales(state, 43), false);
    assert.equal(spikeImpales(state, 106, true), false);
  }
  for (const state of [1, 4, 129, 143]) {
    const springing = state < 5;
    assert.equal(spikeStatus(state), springing ? "springing" : "sprung");
    assert.equal(spikeImpales(state, 6), false);
    assert.equal(spikeImpales(state, 7), springing);
    assert.equal(spikeImpales(state, 14), springing);
    assert.equal(spikeImpales(state, 15), false);
    assert.equal(spikeImpales(state, 26), true);
    assert.equal(spikeImpales(state, 43), true);
    assert.equal(spikeImpales(state, 106, true), true);
  }
});

test("CTRL checks spikes underfoot before considering a spike behind the landing", () => {
  const typeAt = (column: number) => [1, 2, 2, 1][column]!;
  assert.equal(spikeLandingColumn(2, 1, 13, typeAt), 2);
  assert.equal(spikeLandingColumn(3, 1, 11, typeAt), null);
  assert.equal(spikeLandingColumn(3, 1, 12, typeAt), 2);
  assert.equal(spikeLandingColumn(0, -1, 12, typeAt), 1);
});
