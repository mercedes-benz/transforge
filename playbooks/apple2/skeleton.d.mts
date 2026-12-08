// Declares types for skeleton encounters.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines skeleton Id. */
export const skeletonId: 4;
/** Defines skeleton Encounter. */
export const skeletonEncounter: Readonly<{
  level: number; room: number; column: number; row: number; triggerStart: number; triggerEnd: number;
  bones: number; floor: number; skill: number; strength: number; sword: number; sequence: string; edgeOffset: number;
  landingRoom: number; landingX: number; landingRow: number; landingSequence: string;
}>;
/** Returns should Raise Skeleton. */
export function shouldRaiseSkeleton(state: {
  level: number; room: number; column: number; exitOpen: boolean; opponentActive: boolean; tile: number;
}): boolean;
