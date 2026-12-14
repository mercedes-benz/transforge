// Implements level exits.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// SPECIALK.S: KEYS clears the hardware strobe; KREAD still reports an
// already-held direction. RESTART calls INITINPUT to zero both device latch
// banks, not to discard the physical key states.
/** Update Press. */
export function updatePress(latch, down) {
  if (latch === -1) return -1;
  return down ? latch || -1 : 0;
}

// CTRL.S: Standing dispatches on clrU < 0. Its stair lookup checks underfoot,
// behind and then ahead, stopping at the FIRST exit tile even if it is closed.
// A failed lookup falls through to the normal jump behavior.
/** Find Stair. */
export function findStair(columns, getTile) {
  for (const column of columns) {
    const { type, state } = getTile(column);
    if (type === 0x10) return (state >>> 2) >= 30 ? column : undefined;
  }
}

/** Returns turn Start. */
export function turnStart(block, faceByte) {
  const row = Math.floor(block / 10);
  const column = block % 10;
  return { x: 58 + column * 14 + 14, y: 55 + row * 63, row,
    facing: faceByte === 0xff ? "right" : "left" };
}

/** Returns cut Down. */
export function cutDown({ y, row }) {
  return { y: y - 189, row: row - 3 };
}

// CTRL.S:fallon and CTRLSUBS.S:CHECKLEDGE use the current frame's foot.
/** Returns fall Grab. */
export function fallGrab({ x, y, row, vy, facing, footOffset, button, alive }, tile) {
  const floor = 55 + row * 63;
  if (!alive || !button || vy >= 32 || y + 25 < floor) return;
  const direction = facing === "right" ? 1 : -1;
  const shifted = x - direction * 8;
  const foot = shifted + direction * footOffset;
  const column = Math.floor((foot - 65) / 14);
  const clear = tile(row - 1, column).type;
  const ledge = tile(row - 1, column + direction);
  const space = type => [0, 9, 12, 20].includes(type) || type >= 26;
  if (!space(clear) || clear === 20 || (clear === 12 && direction === 1) || space(ledge.type) ||
      (ledge.type === 11 && (ledge.state & 0x80)) || (ledge.type === 7 && direction === -1)) return;
  const offset = foot - (65 + column * 14);
  return { x: shifted + direction * (direction === 1 ? 13 - offset : offset), y: floor };
}

// SUBS.S:startkid starts ordinary levels with the turn sequence. The source
// seeds CharFace inverted before turn's aboutface; apply both operations, not
// a visual convention that treats the blueprint byte FF as right. Start at
// turnStart before advancing the cursor to frame 45, not stand (15). L7's
// STARTKID1 immediately cuts down if CharScrn is 17, preserving x, facing,
// frame and velocities, wrapping y and row via cutDown. FirstFrame displays
// the linked room at tick zero. STARTKID1 clears weightless; only the
// effect-3 potion sets it. CUTCHECK waits two ticks after drawbg. During
// action 3/4/5 it cannot cut up, and cuts down at unsigned y >= 215.
// FRAMEDEF.S marks frame 46 for floor checks: on L7 tick 1 RDBLOCK
// resolves room 1 row -1 to room 17 row 2, where there is no floor.
// CTRL.S:onground enters stepfall immediately, so CUTCHECK cannot cut up.
// CTRL.S:falling only calls fallGrab while unsigned y is below the current
// floor. When crossing an empty floor plane it increments the row without
// grabbing that tick. CHECKFLOOR also calls fallGrab on action 3 frames
// 102–105. On a grab reset vertical velocity, emit fallhang frame 80,
// then hang frame 91, and stun for 12 ticks. CTRL.S:hanging uses hangstraight
// (action 6) by a wall; the same climb control applies once unstunned.
// CTRL.S:GENCTRL does not dispatch standing-U on frames 45–49.
// Keep the Level 1 stepfall and Level 13 running
// exceptions. TOPCTRL.S:entrance / MOVER.S:CLOSEEXIT start the entrance at
// 172, mode 3. NextFrame runs animtrans before DoKid: exit state is 132 on
// the first gameplay tick and 72 on the second, below the 120 stair threshold
// before the first standing control frame. Apply source gatevel, not a
// hard-coded entrance blackout or an artificial release requirement.
//
// CTRL.S:Stairs aligns at getblockej + 10 and faces left. Animate SEQTABLE.S:
// climbstairs with the verified sequence commands and emitted frames, without
// dispatching movement during the climb. COLL.S:animchar executes its sole
// nextlevel opcode on tick 33, then TOPCTRL.S:MainLoop consumes it after the
// tick. Do not synthesize a second trigger, skip frames, or let the old actor
// keep advancing after the transition.
//
// TOPCTRL.S:NextFrame: after the usual room-cut dispatch, L6 room 1 with
// unsigned Y < 20 signals L7 (Y <- -1); L12 room 23 signals L13 directly,
// suppressing the next-level message and timer request. These are runtime
// handoffs, not alternate implementations of the room-cut hook.
