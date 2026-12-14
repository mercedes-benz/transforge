// Declares types for spike hazards.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines spike Tile. */
export const spikeTile: 2;
/** Defines spike Jam State. */
export const spikeJamState: 255;
/** Defines impale Frame. */
export const impaleFrame: 177;
/** Returns trigger Spike. */
export function triggerSpike(state: number): { state: number; start: boolean };
/** Returns advance Spike. */
export function advanceSpike(state: number): number;
/** Returns spike Status. */
export function spikeStatus(state: number): 'safe' | 'springing' | 'sprung';
/** Returns spike Frame. */
export function spikeFrame(state: number): number;
/** Returns spike Images. */
export function spikeImages(state: number): [number, number];
/** Returns spike Landing Column. */
export function spikeLandingColumn(column: number, facing: number, distance: number, typeAt: (column: number) => number): number | null;
/** Returns spike Impales. */
export function spikeImpales(state: number, pose: number, landed?: boolean): boolean;
