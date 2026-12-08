// Declares types for gates and pressure plates.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Transition = { state: number; mode: number | null };

/** Returns gate Initial State. */
export function gateInitialState(modifier: number): number;
/** Returns gate Clearance. */
export function gateClearance(state: number): number;
/** Returns trigger Gate. */
export function triggerGate(state: number, plate: 'lower' | 'raise' | 'jam'): Transition;
/** Returns advance Gate. */
export function advanceGate(state: number, mode: number): Transition;
/** Returns plate Initial Timer. */
export function plateInitialTimer(linkMapByte: number): number;
/** Returns press Plate Timer. */
export function pressPlateTimer(timer: number): number | null;
/** Returns advance Plate Timer. */
export function advancePlateTimer(timer: number): number;
