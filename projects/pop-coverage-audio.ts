// Defines source-oracle audio coverage probes.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type ProbeStep = { op: string; args: unknown; expect?: Record<string, number | string | boolean> };

/** Builds the audio probes using the shared frame-step operations. */
export function audioCoverage(looseFloor: ProbeStep[], load: (level: number) => ProbeStep,
  position: (level: number, room: number, block: number) => ProbeStep,
  step: (ticks: number, keys: string[], expect?: ProbeStep["expect"]) => ProbeStep) {
  return [
    { id: "jaw-close", steps: [load(3), position(3, 16, 20), step(1, [], { audioCues: "" }),
      step(1, [], { audioCues: "JawsClash", audioScheduled: 0 }), step(1, [], { audioCues: "GateSlam" }),
      step(2, [], { audioCues: "JawsClash" })] },
    { id: "plate-edge", steps: [load(7), position(7, 7, 27), step(1, [], { audioCues: "PlateDown" }),
      position(7, 7, 20), step(4, [], { audioCues: "PlateUp,RaisingGate" })] },
    { id: "loose-crash", steps: [...looseFloor.slice(0, -2),
      step(1, [], { shatteredLooseFloors: 1, audioCues: "LooseCrash" })] },
  ];
}
