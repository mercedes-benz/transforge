// Declares types for chomper hazards.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines chomper Tile. */
export const chomperTile: 18;
/** Defines halved Frame. */
export const halvedFrame: 178;
/** Returns chomper Phase. */
export function chomperPhase(state: number): number;
/** Returns chomper Smeared. */
export function chomperSmeared(state: number): boolean;
/** Returns chomper Frame. */
export function chomperFrame(state: number): number;
/** Returns smear Chomper. */
export function smearChomper(state: number): number;
/** Returns trigger Chomper Row. */
export function triggerChomperRow(states: number[]): (number | null)[];
/** Returns advance Chomper. */
export function advanceChomper(state: number, sameRoomAndRow: boolean, playerAlive: boolean):
  { state: number; active: boolean; clash: boolean };
/** Returns chomper Hits. */
export function chomperHits(state: number, barrierLeft: number, bodyLeft: number, bodyRight: number, thin: boolean): boolean;
