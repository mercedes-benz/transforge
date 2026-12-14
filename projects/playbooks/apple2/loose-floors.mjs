// Implements loose floors.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// CTRL.S:CHECKPRESS and MOVER.S:BREAKLOOSE1/animfloor. A required floor only
// wiggles; the detaching transition starts at 1, and reaches Ffalling = 10.
/** Returns trigger Loose Floor. */
export function triggerLooseFloor(rawType, state) {
  return (rawType & 31) === 11 && !(rawType & 32) && (state === 0 || (state & 128)) ? 1 : state;
}

/** Returns advance Loose Tile. */
export function advanceLooseTile(state) {
  if (state === 0) return { state, detached: false };
  if (state & 128) return { state: state === 131 ? 0 : state + 1, detached: false };
  return state + 1 >= 10 ? { state: 0, detached: true } : { state: state + 1, detached: false };
}

// MOVER.S:animfloor starts a MOB at BlockBot+1; TABLES.S uses a different
// floor plane for the MOB (BlockAy+1) than for the actor (FloorY+1).
/** Returns falling Floor. */
export function fallingFloor(room, row, column) {
  return { room, row, column, y: 65 + row * 63, velocity: 0 };
}

/** Returns advance Falling Floor. */
export function advanceFallingFloor(floor, tileType, roomBelow) {
  let { room, row, column, y, velocity } = floor;
  if (velocity < 0) return { floor: velocity === -1 ? null : { ...floor, velocity: velocity + 1 } };
  if (velocity < 29) velocity += 3;
  y += velocity;
  if (!room) return { floor: { ...floor, y, velocity: y >= 209 ? -1 : velocity } };
  const plane = 62 + row * 63;
  if (y < plane) return { floor: { ...floor, y, velocity } };
  const type = tileType(room, row, column) & 31;
  const event = { room, row, column, type };
  if (type !== 0 && type !== 11) {
    return { floor: { ...floor, y: plane, velocity: -1 },
      impact: { ...event, plate: type === 6 || type === 15, rubble: [1, 2, 6, 10, 15, 19].includes(type) } };
  }
  const broken = type === 11 ? event : undefined;
  if (broken) velocity >>= 1;
  const through = (atY) => row === 2
    ? { room: roomBelow(room), row: 0, column, y: atY - 192, velocity }
    : { room, row: row + 1, column, y: atY, velocity };
  return { floor: through(y), ...(broken ? { broken, extra: through(y + 6) } : {}) };
}

// Run existing MOBs before advancing tile transitions (TOPCTRL.S:NextFrame).
// Apply each result to the same tile state used by collision and packed HGR
// rendering. Use SHAKEM1 to start idle loose tiles in the impact row at
// state 128. Trigger a pressplate or jam an upressplate using its original
// link before replacing it with rubble. Keep offscreen MOBs running. Render
// frame Ffalling from source artwork; ATM includes the near edge of the room
// below. ANIMMOB increments the negative timer during the impact tick.
