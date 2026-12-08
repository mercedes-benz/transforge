// Implements spikes.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const extensionFrame = 5;
const endFrame = 9;
const hold = 128 + 15;
const jammed = 255;
const imagesA = [0, 0x22, 0x24, 0x26, 0x28, 0x2a, 0x28, 0x24, 0x22, 0];
const imagesB = [0, 0x23, 0x25, 0x27, 0x29, 0x2b, 0x29, 0x25, 0x23, 0];

/** Defines spike Tile. */
export const spikeTile = 2;
/** Defines spike Jam State. */
export const spikeJamState = jammed;
/** Defines impale Frame. */
export const impaleFrame = 177;

/** Returns trigger Spike. */
export function triggerSpike(state) {
  // MOVER.S: TRIGSPIKES queues state zero without changing it this turn.
  return { state: state >= 128 && state !== jammed ? hold : state, start: state === 0 };
}

/** Returns advance Spike. */
export function advanceSpike(state) {
  // MOVER.S: animspikes, run by TOPCTRL before actor updates.
  if (state === jammed) return jammed;
  if (state >= 128) return state === 129 ? extensionFrame + 1 : state - 1;
  if (state + 1 === extensionFrame) return hold;
  return state + 1 === endFrame ? 0 : state + 1;
}

/** Returns spike Status. */
export function spikeStatus(state) {
  // MOVER.S: GETSPIKES.
  if (state >= 128) return state === jammed ? 'safe' : 'sprung';
  return state > 0 && state < extensionFrame ? 'springing' : 'safe';
}

/** Defines spike Frame. */
export const spikeFrame = state => state >= 128 ? extensionFrame : state;
/** Defines spike Images. */
export const spikeImages = state => [imagesA[spikeFrame(state)], imagesB[spikeFrame(state)]];

/** Returns spike Landing Column. */
export function spikeLandingColumn(column, facing, distance, typeAt) {
  if (typeAt(column) === spikeTile) return column;
  const behind = column - facing;
  return distance >= 12 && typeAt(behind) === spikeTile ? behind : null;
}

/** Returns spike Impales. */
export function spikeImpales(state, pose, landed = false) {
  // CTRL.S: CHECKIMPALE and CHECKFLOOR:hitspikes.
  const status = spikeStatus(state);
  if (landed || pose === 43 || pose === 26) return status !== 'safe';
  return pose >= 7 && pose < 15 && status === 'springing';
}
