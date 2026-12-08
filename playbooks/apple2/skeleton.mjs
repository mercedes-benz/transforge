// Implements skeleton.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Defines skeleton Id. */
export const skeletonId = 4;
/** Defines skeleton Encounter. */
export const skeletonEncounter = Object.freeze({
  level: 3, room: 1, column: 5, row: 1, triggerStart: 2, triggerEnd: 3,
  bones: 21, floor: 1, skill: 2, strength: 3, sword: 2, sequence: "arise", edgeOffset: 14,
  landingRoom: 3, landingX: 0x85, landingRow: 1, landingSequence: "landengarde",
});

/** Returns should Raise Skeleton. */
export function shouldRaiseSkeleton({ level, room, column, exitOpen, opponentActive, tile }) {
  const rules = skeletonEncounter;
  return level === rules.level && room === rules.room && exitOpen && !opponentActive &&
    column >= rules.triggerStart && column <= rules.triggerEnd && tile === rules.bones;
}
