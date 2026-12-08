// Declares types for potion effects.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
type Player = { strength: number; maxStrength: number; inverted: boolean };
/** Defines initial Potion State. */
export const initialPotionState: (modifier: number) => number;
/** Defines potion Effect Id. */
export const potionEffectId: (state: number) => number;
/** Apply Potion. */
export function applyPotion(effect: number, player: Player): Partial<Player & { weightless: number; vibes: number }>;
/** Returns tick Weightlessness. */
export function tickWeightlessness(weightless: number, vibes: number): { weightless: number; vibes: number };
/** Returns fall Velocity. */
export function fallVelocity(velocity: number, weightless: number): number;
