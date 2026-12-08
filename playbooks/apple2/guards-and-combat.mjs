// Implements guards and combat.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
const baseStrength = [4, 3, 3, 3, 3, 4, 5, 4, 4, 5, 5, 5, 4, 6];
const extraStrength = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
const strike = [75, 100, 75, 75, 75, 50, 100, 220, 0, 60, 40, 60];
const restrike = [0, 0, 0, 5, 5, 175, 20, 10, 0, 255, 255, 150];
const block = [0, 150, 150, 200, 200, 255, 200, 250, 0, 255, 255, 255];
const impairedBlock = [0, 75, 75, 100, 100, 145, 100, 250, 0, 145, 255, 175];
const advance = [255, 200, 200, 200, 255, 255, 200, 0, 0, 255, 100, 100];
const recovery = [20, 20, 20, 20, 10, 10, 10, 10, 0, 10, 0, 0];

/** Defines guard Strength. */
export const guardStrength = (level, skill) => baseStrength[level] + extraStrength[skill];
/** Defines guard Recovery. */
export const guardRecovery = skill => recovery[skill];
/** Defines sword Tile. */
export const swordTile = 22;
/** Defines next Combat Byte. */
export const nextCombatByte = seed => (5 * seed + 23) & 255;

// CTRLSUBS.S:GETOPDIST. Opposite facings account for the sprite width.
/** Returns sword Distance. */
export function swordDistance(actor, opponent) {
  if (actor.room !== opponent.room) return 127;
  const dx = Math.max(-127, Math.min(127, opponent.x - actor.x));
  const ahead = actor.facing === 'left' ? -dx : dx;
  return actor.facing === opponent.facing ? ahead : Math.min(127, ahead + 13);
}

// MISC.S:CHECKALERT. Only a solid barrier obstructs sight; gaps obstruct a fight.
/** Returns enemy Alert. */
export function enemyAlert(actor, opponent, cell, isSpace) {
  if (!actor.alive || !opponent.alive || actor.room !== opponent.room || actor.row !== opponent.row ||
      !actor.frameRef || (actor.frameRef >= 219 && actor.frameRef < 229)) return 0;
  let first = Math.min(actor.column, opponent.column), last = Math.max(actor.column, opponent.column);
  if (cell(first).type === 18) first++;
  if (cell(last).type === 4) last--;
  let alert = 2;
  for (let column = first; column <= last; column++) {
    const { type, state } = cell(column);
    if ([7, 12, 20].includes(type)) return 0;
    if (type === 11 || type === 18 || (type === 4 ? state < 112 : isSpace(type))) alert = 1;
  }
  return alert;
}

/** Returns should Draw Sword. */
export function shouldDrawSword(distance, alert, { hasSword, offGuard, actionHeld }) {
  return hasSword && (!offGuard || actionHeld) && alert === 2 && distance >= -10 && distance < 90;
}

// AUTO.S:GuardProg, Alert, EnGarde and GenFight. Random draws are injected
// so the fixed-tick simulation and its probes can replay the same decisions.
/** Returns guard Intent. */
export function guardIntent(state, nextByte) {
  const { alert, distance, skill, sword, frame, opponentSword, opponentFrame, opponentAction, sameFacing,
    refract, justBlocked, patience, roomAheadSolid, heard, playerAlive } = state;
  if (!playerAlive) return 'wait';
  if (sword !== 2) {
    if (heard && distance < -4) return 'turn';
    return alert && distance >= -8 ? 'draw' : 'wait';
  }
  if (frame === 166 || frame < 150 || alert === 1) return 'wait';
  if (!alert) return 'sheathe';
  if (distance < 0) return distance >= -4 ? 'wait' : 'turn';
  if (distance >= 12 && opponentAction === 5 && opponentFrame >= 102 && opponentFrame < 118) return 'wait';
  if (distance >= 35) {
    if (refract) return 'wait';
    if (!sameFacing && opponentFrame >= 7 && opponentFrame < 15) return distance < 40 ? 'strike' : 'wait';
    if (!sameFacing && opponentFrame >= 34 && opponentFrame < 44) return distance < 50 ? 'strike' : 'wait';
    return roomAheadSolid ? 'advance' : 'retreat';
  }
  if (distance < 12) return sameFacing ? 'advance' : 'retreat';
  if (opponentSword !== 2) return refract ? 'wait' : distance < 29 ? 'strike' : 'advance';
  if ([152, 153, 162].includes(opponentFrame) && nextByte() < (justBlocked ? impairedBlock : block)[skill]) return 'block';
  if (refract) return 'wait';
  if (distance < 29) {
    if ([151, 169].includes(opponentFrame)) return 'wait';
    return nextByte() < ([150, 161].includes(frame) ? restrike : strike)[skill] ? 'strike' : 'wait';
  }
  return (!skill || !patience) && nextByte() < advance[skill] ? 'advance' : 'wait';
}

/** Returns sword Contact. */
export function swordContact(attacker, defender) {
  if (!attacker.alive || !defender.alive || attacker.room !== defender.room || attacker.row !== defender.row ||
      attacker.sword !== 2 || ![153, 154].includes(attacker.frameRef)) return 'none';
  const distance = swordDistance(attacker, defender);
  if (distance >= 0 && distance < 29 && [150, 161].includes(defender.frameRef)) return 'block';
  return attacker.frameRef === 154 && distance >= (defender.sword === 2 ? 12 : 8) && distance < 29 ? 'hit' : 'none';
}

/** Returns combat Contacts. */
export function combatContacts(player, guard) {
  const playerStrike = swordContact(player, guard);
  const guardStrike = swordContact(guard, player);
  return { playerStrike, guardStrike: playerStrike === 'hit' && guardStrike === 'hit' ? 'none' : guardStrike };
}

/** Returns stab Strength. */
export function stabStrength({ strength, sword, skeleton }) {
  if (sword !== 2) return 0;
  return skeleton ? strength : Math.max(0, strength - 1);
}
