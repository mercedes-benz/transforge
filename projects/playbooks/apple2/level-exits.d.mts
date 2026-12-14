// Declares types for level exits.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Update Press. */
export function updatePress(latch: -1 | 0 | 1, down: boolean): -1 | 0 | 1;
/** Find Stair. */
export function findStair(columns: number[], getTile: (column: number) => { type: number; state: number }): number | undefined;
/** Returns turn Start. */
export function turnStart(block: number, faceByte: number): { x: number; y: number; row: number; facing: "right" | "left" };
/** Returns cut Down. */
export function cutDown(actor: { y: number; row: number }): { y: number; row: number };
/** Returns fall Grab. */
export function fallGrab(actor: { x: number; y: number; row: number; vy: number; facing: "right" | "left"; footOffset: number; button: boolean; alive: boolean },
  tile: (row: number, column: number) => { type: number; state: number }): { x: number; y: number } | undefined;
