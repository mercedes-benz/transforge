// Declares types for loose floor tiles.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Location = { room: number; row: number; column: number };
type Floor = Location & { y: number; velocity: number };
type Tile = Location & { type: number };
/** Returns trigger Loose Floor. */
export function triggerLooseFloor(rawType: number, state: number): number;
/** Returns advance Loose Tile. */
export function advanceLooseTile(state: number): { state: number; detached: boolean };
/** Returns falling Floor. */
export function fallingFloor(room: number, row: number, column: number): Floor;
/** Returns advance Falling Floor. */
export function advanceFallingFloor(floor: Floor,
  tileType: (room: number, row: number, column: number) => number,
  roomBelow: (room: number) => number): {
    floor: Floor | null; broken?: Tile; extra?: Floor;
    impact?: Tile & { plate: boolean; rubble: boolean };
  };
