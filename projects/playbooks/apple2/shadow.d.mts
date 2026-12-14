// Declares types for shadow encounters.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines shadow Id. */
export const shadowId: 1;
/** Defines mirror. */
export const mirror: Readonly<{ level: number; room: number; column: number; row: number; tile: number; broken: number; offset: number }>;
/** Defines thief. */
export const thief: Readonly<{ level: number; room: number; gateColumn: number; flaskColumn: number; gateThreshold: number; x: number; y: number }>;
/** Defines plunge. */
export const plunge: Readonly<{ level: number; room: number; x: number; y: number; row: number; jumpFrame: number; jumpX: number }>;
/** Defines reunion. */
export const reunion: Readonly<{ level: number; room: number; swordColumn: number; below: number; x: number; y: number;
  dropX: number; strength: number; mergeTicks: number; flashTicks: number; bridgeRoom: number; bridgeApproach: number; bridgeStart: number }>;
/** Returns thief Command. */
export function thiefCommand(tick: number): string | undefined;
/** Returns breaks Mirror. */
export function breaksMirror(state: { level: number; room: number; row: number; column: number; frame: number; facing: string; tile: number; state: number; id: number }): boolean;
/** Returns phantom Bridge. */
export function phantomBridge(state: { level: number; room: number; row: number; column: number; mergeTimer: number; space: boolean }): boolean;
/** Returns linked Shadow Death. */
export function linkedShadowDeath(state: { level: number; id: number; alive: boolean; opponentId: number; opponentAlive: boolean }): boolean;
