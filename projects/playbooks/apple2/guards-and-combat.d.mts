// Declares types for guards and combat.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Combatant = {
  x: number; row: number; room: number; facing: 'left' | 'right'; alive: boolean; sword: number; frameRef: number;
};
type GuardDecision = {
  alert: number; distance: number; skill: number; sword: number; frame: number; opponentSword: number;
  opponentFrame: number; opponentAction: number; sameFacing: boolean; refract: number; justBlocked: number;
  patience: number; roomAheadSolid: boolean; heard: boolean; playerAlive: boolean;
};
type Contact = 'none' | 'block' | 'hit';

/** Returns guard Strength. */
export function guardStrength(level: number, skill: number): number;
/** Returns guard Recovery. */
export function guardRecovery(skill: number): number;
/** Defines sword Tile. */
export const swordTile: number;
/** Returns next Combat Byte. */
export function nextCombatByte(seed: number): number;
/** Returns sword Distance. */
export function swordDistance(actor: Combatant, opponent: Combatant): number;
/** Returns enemy Alert. */
export function enemyAlert(actor: Combatant & { column: number }, opponent: Combatant & { column: number },
  cell: (column: number) => { type: number; state?: number }, isSpace: (type: number) => boolean): number;
/** Returns should Draw Sword. */
export function shouldDrawSword(distance: number, alert: number,
  input: { hasSword: boolean; offGuard: boolean; actionHeld: boolean }): boolean;
/** Returns guard Intent. */
export function guardIntent(state: GuardDecision, nextByte: () => number):
  'wait' | 'turn' | 'draw' | 'sheathe' | 'strike' | 'advance' | 'retreat' | 'block';
/** Returns sword Contact. */
export function swordContact(attacker: Combatant, defender: Combatant): Contact;
/** Returns combat Contacts. */
export function combatContacts(player: Combatant, guard: Combatant): { playerStrike: Contact; guardStrike: Contact };
/** Returns stab Strength. */
export function stabStrength(actor: { strength: number; sword: number; skeleton?: boolean }): number;
