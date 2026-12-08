// Implements gates and plates.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const fullOpen = 47 * 4;
const holdOpen = fullOpen + 50;
const jammed = 255;
const fastClose = [0, 0, 0, 20, 40, 60, 80, 100, 120];

/** Defines gate Initial State. */
export const gateInitialState = modifier => modifier === 1 ? fullOpen : 0;
/** Defines gate Clearance. */
export const gateClearance = state => (state >>> 2) + 6;

// MOVER.S:TRIGGATE. A null mode leaves an existing transition untouched.
/** Returns trigger Gate. */
export function triggerGate(state, plate) {
  if (plate === 'lower') return { state, mode: state ? 3 : null };
  if (state < fullOpen) return { state, mode: plate === 'jam' ? 2 : 1 };
  return { state: plate === 'jam' || state === jammed ? jammed : holdOpen, mode: null };
}

// MOVER.S:ANIMGATE. Fast closing stops on borrow, not on an exact zero.
/** Returns advance Gate. */
export function advanceGate(state, mode) {
  if (mode >= 3) {
    const next = Math.min(mode + 1, fastClose.length - 1);
    const position = state - fastClose[next];
    return position < 0 ? { state: 0, mode: null } : { state: position, mode: next };
  }
  if (state === jammed) return { state, mode: null };
  if (mode === 0) {
    const position = Math.max(0, state - 1);
    return { state: position, mode: position ? 0 : null };
  }
  const position = state + 4;
  if (position < fullOpen) return { state: position, mode };
  return mode === 2 ? { state: jammed, mode: null } : { state: holdOpen, mode: 0 };
}

/** Defines plate Initial Timer. */
export const plateInitialTimer = linkMapByte => linkMapByte & 31;
/** Defines press Plate Timer. */
export const pressPlateTimer = timer => timer === 31 ? null : 5;
/** Defines advance Plate Timer. */
export const advancePlateTimer = timer => Math.max(1, timer - 1);

// MOVER.S:TRIGGER follows LINKLOC until the last flag, using the room bits
// from both tables. Plate timers use only the low five bits of LINKMAP.
// MOVER.S:MAKERUBBLE triggers a normal plate as lower, but changes a raise
// plate to rubble before triggering it, so its gates open and jam.
