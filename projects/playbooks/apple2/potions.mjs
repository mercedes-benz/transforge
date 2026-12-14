// Implements potions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
// FRAMEADV.S:GETINITOBJ stores the blueprint modifier in the top three
// bits of BlueSpec, independent of the lower bubbling animation bits.
/** Defines initial Potion State. */
export const initialPotionState = modifier => (modifier & 7) << 5;
/** Defines potion Effect Id. */
export const potionEffectId = state => (state & 255) >>> 5;

// MISC.S:POTIONEFFECT and CTRLSUBS.S:BOOSTMETER/RECHARGEMETER.
/** Apply Potion. */
export function applyPotion(effect, { strength, maxStrength, inverted }) {
  switch (effect) {
    case 1: return { strength: Math.min(maxStrength, strength + 1) };
    case 2: {
      const boosted = maxStrength < 10 ? maxStrength + 1 : maxStrength;
      return { strength: boosted, maxStrength: boosted };
    }
    case 3: return { weightless: 200, vibes: 3 };
    case 4: return { inverted: !inverted };
    case 5: return { strength: Math.max(0, strength - 1) };
    default: return {};
  }
}

// TOPCTRL.S:WTLESSFLASH decrements before the animation's effect opcode.
/** Returns tick Weightlessness. */
export function tickWeightlessness(weightless, vibes) {
  if (!weightless) return { weightless, vibes };
  const remaining = weightless - 1;
  return { weightless: remaining, vibes: remaining >= 15 ? 255 : remaining > 0 ? (vibes ^ 255) : 0 };
}

// SUBS.S:GRAVITY (freefall only).
/** Returns fall Velocity. */
export function fallVelocity(velocity, weightless) {
  return weightless ? Math.min(velocity + 1, 4) : Math.min(velocity + 3, 33);
}

// CTRL.S:Standing/Crouching, TryPickup and PickItUp require a fresh action
// press while standing or crouching; if the flask is underfoot, first use
// the source rear-tile test. When standing, align and enter crouch. When
// crouched, remove flask to floor and save its effect pending animation.
// SEQTABLE.S:drinkpotion emits effect 1 before frame index 18 (one-based).
// COLL.S:ANIMCHAR executes that opcode for the kid, not at pickup. Keep the
// source pending strength/death semantics. If inverted, flip final canvas
// vertically, not game coordinates; TOPCTRL resets it on death/restart.
// SUBS.S:PAGEFLIP selects the monochrome switch for nonzero vibes.
// The weightless sequence branches are in SEQTABLE.S; use the verified
// commands (including ifwtless and their carried deltas), not just a speed
// change. Leave sword pickup, audio and HUD to their separate slices.
