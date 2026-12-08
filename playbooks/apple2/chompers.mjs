// Implements chompers.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines chomper Tile. */
export const chomperTile = 18;
/** Defines halved Frame. */
export const halvedFrame = 178;
const closed = 2;
const retracted = 6;
const period = 15;
const smear = 0x80;
const sequence = [4, 3, 1, 2, 5, 4, 4];

/** Defines chomper Phase. */
export const chomperPhase = state => state & 0x7f;
/** Defines chomper Smeared. */
export const chomperSmeared = state => Boolean(state & smear);
/** Defines chomper Frame. */
export const chomperFrame = state => sequence[Math.min(chomperPhase(state), retracted)] - 1;
/** Defines smear Chomper. */
export const smearChomper = state => state | smear;

/** Returns trigger Chomper Row. */
export function triggerChomperRow(states) {
  // SUBS.S: ADDSLICERS seeds eligible chomper timers in column order.
  let timer = period;
  return states.map(state => {
    const phase = chomperPhase(state);
    if (phase > 0 && phase < retracted) return null;
    const next = (state & smear) | timer;
    timer -= 3;
    if (timer < retracted) timer += period + 1 - retracted;
    return next;
  });
}

/** Returns advance Chomper. */
export function advanceChomper(state, sameRoomAndRow, playerAlive) {
  // MOVER.S: animslicer keeps a smeared jaw moving after the player's death.
  const current = chomperPhase(state);
  const phase = current >= period ? 1 : current + 1;
  const active = phase < retracted || (sameRoomAndRow && (playerAlive || chomperSmeared(state)));
  return { state: (state & smear) | phase, active, clash: phase === closed };
}

/** Returns chomper Hits. */
export function chomperHits(state, barrierLeft, bodyLeft, bodyRight, thin) {
  // COLL.S: BarL/BarR type 3 with the CTRLSUBS.S GETEDGES inset.
  const inset = thin ? 3 : 0;
  return chomperPhase(state) === closed &&
    barrierLeft < bodyRight - inset && barrierLeft + 2 > bodyLeft + inset;
}
