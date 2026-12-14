// Declares types for heads-up display rendering.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Hud = {
  elapsed: number; nextTime: number; request: number; message: string; timer: number;
  page: number; deadTicks: number; continueEnded: boolean; display?: boolean;
};
type Layer = { image: number; x: number; y: number; shift: number; mask: string; mirror: boolean };
type Actor = {
  level: number; alive: boolean; row: number; column: number; action: number;
  strength: number; maxStrength: number; guardStrength: number; guardId?: number;
};
/** Defines ticks Per Minute. */
export const ticksPerMinute: 725;
/** Returns remaining Time. */
export function remainingTime(elapsed: number): { minutes: number; seconds: number };
/** Start Hud. */
export function startHud(level: number, previous?: Hud, showTime?: boolean): Hud;
/** Returns advance Hud. */
export function advanceHud(hud: Hud, state: {
  level: number; alive: boolean; frame: number; requestTime?: boolean; clockStopped?: boolean; deathCue?: boolean;
}): Hud;
/** Returns hud Message. */
export function hudMessage(hud: Hud, level: number, alive: boolean): string;
/** Returns strength Layers. */
export function strengthLayers(strength: number, maximum: number, flashingPage: number, opponent?: boolean): Layer[];
/** Returns visible Opponent Strength. */
export function visibleOpponentStrength(strength: number, id: number | undefined, level: number): number;
/** Returns hud Layers. */
export function hudLayers(hud: Hud, actor: Actor): Layer[];
/** Returns hud Frame Id. */
export function hudFrameId(image: number): string;
/** Returns paint Hud. */
export function paintHud(packed: Uint8Array, layers: Layer[], lookup: (id: string) => Uint8Array[]): void;
