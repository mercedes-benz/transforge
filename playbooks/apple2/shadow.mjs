// Implements shadow.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines shadow Id. */
export const shadowId = 1;
/** Defines mirror. */
export const mirror = Object.freeze({ level: 4, room: 4, column: 4, row: 0, tile: 13, broken: 86, offset: 10 });
/** Defines thief. */
export const thief = Object.freeze({ level: 5, room: 24, gateColumn: 1, flaskColumn: 3, gateThreshold: 20, x: 0x37, y: 0x37 });
/** Defines plunge. */
export const plunge = Object.freeze({ level: 6, room: 1, x: 0x51, y: 0x76, row: 1, jumpFrame: 43, jumpX: 0x80 });
/** Defines reunion. */
export const reunion = Object.freeze({ level: 12, room: 15, swordColumn: 1, below: 18, x: 0x51, y: 0xf0,
  dropX: 150, strength: 4, mergeTicks: 42, flashTicks: 10, bridgeRoom: 2, bridgeApproach: 13, bridgeStart: 6 });

const thiefPlayback = Object.freeze([[0, "center"], [1, "forward"], [14, "center"], [18, "press"],
  [29, "release"], [45, "back"], [49, "forward"], [255, "end"]]);

/** Returns thief Command. */
export function thiefCommand(tick) {
  return thiefPlayback.findLast(([start]) => tick >= start)?.[1];
}

/** Returns breaks Mirror. */
export function breaksMirror({ level, room, row, column, frame, facing, tile, state, id }) {
  return level === mirror.level && room === mirror.room && row === mirror.row && column === mirror.column &&
    tile === mirror.tile && state !== mirror.broken && id === 0 && facing === "left" && frame >= 39 && frame < 44;
}

/** Returns phantom Bridge. */
export function phantomBridge({ level, room, row, column, mergeTimer, space }) {
  return level === reunion.level && row === 0 && mergeTimer < 0 && space &&
    (room === reunion.bridgeRoom || (room === reunion.bridgeApproach && column >= reunion.bridgeStart));
}

/** Returns linked Shadow Death. */
export function linkedShadowDeath({ level, id, alive, opponentId, opponentAlive }) {
  return level === reunion.level && alive && !opponentAlive &&
    ((id === 0 && opponentId === shadowId) || (id === shadowId && opponentId === 0));
}
