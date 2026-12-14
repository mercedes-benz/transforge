// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readdir } from "node:fs/promises";

const internalAliases = "internal-twin-asset-aliases.ts";
const hasInternalAliases = (await readdir(new URL(".", import.meta.url), { withFileTypes: true }))
  .some(file => file.isFile() && file.name === internalAliases);
const extraAliases: ReadonlyArray<readonly [string, string]> = hasInternalAliases
  ? (await import(new URL(internalAliases, import.meta.url).href) as {
    twinAssetAliases: ReadonlyArray<readonly [string, string]>;
  }).twinAssetAliases
  : [];

export const movedPlaybookAssets: ReadonlyMap<string, string> = new Map([
  ...extraAliases,
  ["playbooks/apple2-6502-html5.console.yaml", "projects/playbooks/apple2-6502-html5.console.yaml"],
  ["playbooks/apple2-6502-html5.yaml", "projects/playbooks/apple2-6502-html5.yaml"],
  ["playbooks/apple2/check-ntsc.mjs", "projects/playbooks/apple2/check-ntsc.mjs"],
  ["playbooks/apple2/chompers.mjs", "projects/playbooks/apple2/chompers.mjs"],
  ["playbooks/apple2/gates-and-plates.mjs", "projects/playbooks/apple2/gates-and-plates.mjs"],
  ["playbooks/apple2/guards-and-combat.mjs", "projects/playbooks/apple2/guards-and-combat.mjs"],
  ["playbooks/apple2/hires.mjs", "projects/playbooks/apple2/hires.mjs"],
  ["playbooks/apple2/hud.mjs", "projects/playbooks/apple2/hud.mjs"],
  ["playbooks/apple2/level-exits.mjs", "projects/playbooks/apple2/level-exits.mjs"],
  ["playbooks/apple2/loose-floors.mjs", "projects/playbooks/apple2/loose-floors.mjs"],
  ["playbooks/apple2/potions.mjs", "projects/playbooks/apple2/potions.mjs"],
  ["playbooks/apple2/shadow.mjs", "projects/playbooks/apple2/shadow.mjs"],
  ["playbooks/apple2/skeleton.mjs", "projects/playbooks/apple2/skeleton.mjs"],
  ["playbooks/apple2/speaker.mjs", "projects/playbooks/apple2/speaker.mjs"],
  ["playbooks/apple2/spikes.mjs", "projects/playbooks/apple2/spikes.mjs"],
  ["prompts/convert-s1-background.hbs", "projects/playbooks/prompts/convert-s1-background.hbs"],
  ["prompts/convert-s10-spikes.hbs", "projects/playbooks/prompts/convert-s10-spikes.hbs"],
  ["prompts/convert-s11-chompers.hbs", "projects/playbooks/prompts/convert-s11-chompers.hbs"],
  ["prompts/convert-s12-live-hud.hbs", "projects/playbooks/prompts/convert-s12-live-hud.hbs"],
  ["prompts/convert-s13-audio.hbs", "projects/playbooks/prompts/convert-s13-audio.hbs"],
  ["prompts/convert-s14-skeleton.hbs", "projects/playbooks/prompts/convert-s14-skeleton.hbs"],
  ["prompts/convert-s15-shadow-mirror.hbs", "projects/playbooks/prompts/convert-s15-shadow-mirror.hbs"],
  ["prompts/convert-s16-shadow-appearances.hbs", "projects/playbooks/prompts/convert-s16-shadow-appearances.hbs"],
  ["prompts/convert-s17-shadow-reunion.hbs", "projects/playbooks/prompts/convert-s17-shadow-reunion.hbs"],
  ["prompts/convert-s2-entry.hbs", "projects/playbooks/prompts/convert-s2-entry.hbs"],
  ["prompts/convert-s3-motion.hbs", "projects/playbooks/prompts/convert-s3-motion.hbs"],
  ["prompts/convert-s4-rooms.hbs", "projects/playbooks/prompts/convert-s4-rooms.hbs"],
  ["prompts/convert-s5-exits.hbs", "projects/playbooks/prompts/convert-s5-exits.hbs"],
  ["prompts/convert-s6-loose-floors.hbs", "projects/playbooks/prompts/convert-s6-loose-floors.hbs"],
  ["prompts/convert-s7-potions.hbs", "projects/playbooks/prompts/convert-s7-potions.hbs"],
  ["prompts/convert-s8-gates-and-plates.hbs", "projects/playbooks/prompts/convert-s8-gates-and-plates.hbs"],
  ["prompts/convert-s9-guards-and-combat.hbs", "projects/playbooks/prompts/convert-s9-guards-and-combat.hbs"],
  ["prompts/salvage-animation.hbs", "projects/playbooks/prompts/salvage-animation.hbs"],
  ["prompts/salvage-art.hbs", "projects/playbooks/prompts/salvage-art.hbs"],
  ["prompts/salvage-combat-art.hbs", "projects/playbooks/prompts/salvage-combat-art.hbs"],
  ["prompts/salvage-composition.hbs", "projects/playbooks/prompts/salvage-composition.hbs"],
  ["prompts/salvage-framemap.hbs", "projects/playbooks/prompts/salvage-framemap.hbs"],
  ["prompts/salvage-gameplay.hbs", "projects/playbooks/prompts/salvage-gameplay.hbs"],
  ["prompts/salvage-levels.hbs", "projects/playbooks/prompts/salvage-levels.hbs"],
  ["prompts/salvage-skeleton-art.hbs", "projects/playbooks/prompts/salvage-skeleton-art.hbs"],
  ["prompts/salvage-sound.hbs", "projects/playbooks/prompts/salvage-sound.hbs"],
]);

export const historicalFrameAttributes: ReadonlyMap<string, string> = new Map([
  ["playbooks/apple2-6502-html5.yaml:framemap", "sword"],
]);
