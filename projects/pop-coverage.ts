// Runs source-oracle game coverage probes in a browser AgentRun.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CrossplaneRunner } from "../src/agents/crossplane.ts";
import { loadPlaybook, playbookSchema } from "../src/playbook/schema.ts";
import { audioCoverage } from "./pop-coverage-audio.ts";
import { checkSpeakerBank } from "./pop-audio.ts";
import { checkSkeletonSource, skeletonProbes } from "./pop-skeleton.ts";
import { checkShadowSource, shadowProbes } from "./pop-shadow.ts";
type ProbeStep = { op: string; args: unknown; expect?: Record<string, number | string | boolean> };
type Probe = { id: string; steps: ProbeStep[] };
const directions = ["left", "right", "up", "down"] as const;
const runsRoot = path.resolve("runs");
const [generated, legacy, referencesFile] = process.argv.slice(2);
if (!generated || !legacy) throw new Error("Pass a generated run root and legacy source root.");
const runDir = path.join(runsRoot, `pop-coverage-${Date.now()}`);
const build = path.join(generated, "target");
const salvaged = path.join(generated, "salvaged");
if (!existsSync(path.join(build, "web/build.mjs")) || !existsSync(path.join(salvaged, "levels.json")))
  throw new Error("Pass a conversion run with its generated target and salvage.");
mkdirSync(runDir, { recursive: true });
const levels = Array.from({ length: 12 }, (_, i) => readFileSync(path.join(legacy, "01 POP Source/Levels", `LEVEL${i + 1}`)));
if (levels.some(level => level.length !== 2304)) throw new Error("Unexpected level file size.");
const links: Probe[] = [];
const exits: Probe[] = [];
const looseFloors: Probe[] = [];
const potions: Probe[] = [];
const load = (level: number): ProbeStep => ({ op: "load", args: level, expect: { level } });
const position = (level: number, room: number, block: number): ProbeStep =>
  ({ op: "position", args: { level, room, block }, expect: { level, room } });
const step = (ticks: number, keys: string[], expect?: ProbeStep["expect"]): ProbeStep =>
  ({ op: "step", args: { keys, ticks }, expect });
const spikeIndex = (24 - 1) * 30 + 15;
const spikeLevel = levels[0]!;
if ((spikeLevel[spikeIndex]! & 31) !== 2 || spikeLevel[720 + spikeIndex] !== 0 ||
    (spikeLevel[spikeIndex - 10]! & 31) !== 0 || (spikeLevel[spikeIndex - 2]! & 31) !== 1)
  throw new Error("Source spike fixture differs.");
const spikes: Probe[] = [
  { id: "L1:extension-hold-retraction", steps: [load(1), position(1, 24, 15),
    step(1, [], { spikeState15: 0, spikeFrame15: 0, spikeStatus15: "safe", playerAlive: true }),
    step(1, [], { spikeState15: 1, spikeFrame15: 1, spikeStatus15: "springing" }),
    step(3, [], { spikeState15: 4, spikeFrame15: 4, playerAlive: true }),
    step(1, [], { spikeState15: 143, spikeFrame15: 5, spikeStatus15: "sprung" }),
    step(16, [], { spikeState15: 143, playerAlive: true }), position(1, 24, 13),
    step(14, [], { spikeState15: 129, spikeFrame15: 5 }),
    step(1, [], { spikeState15: 6, spikeFrame15: 6, spikeStatus15: "safe" }),
    step(3, [], { spikeState15: 0, spikeFrame15: 0, playerAlive: true })] },
  { id: "L1:falling-impalement-and-jam", steps: [load(1), position(1, 24, 5),
    step(32, [], { strength: 0, playerAlive: false, playerCombatFrame: 177,
      spikeState15: 255, spikeFrame15: 5, spikeStatus15: "safe" }),
    step(30, [], { spikeState15: 255, spikeFrame15: 5, playerCombatFrame: 177 })] },
];

const chomperLevel = levels[2]!;
if ((chomperLevel[15 * 30 + 16]! & 31) !== 3)
  throw new Error("Source chomper fixture needs a solid tile in room 16's middle row.");
for (const [room, blocks] of [[5, [4]], [16, [23, 24, 25]]] as const) {
  for (const block of blocks) {
    const index = (room - 1) * 30 + block;
    if ((chomperLevel[index]! & 31) !== 18 || chomperLevel[720 + index] !== 0)
      throw new Error("Source chomper fixture differs.");
  }
}
const chompers: Probe[] = [
  { id: "L3:stagger-and-resume", steps: [load(3), position(3, 16, 20),
    step(0, [], { chomperState23: 15, chomperState24: 12, chomperState25: 9 }),
    step(2, [], { chomperState23: 2, chomperFrame23: 0, chomperState24: 14, chomperState25: 11, playerAlive: true }),
    step(3, [], { chomperState23: 5, chomperState24: 2, chomperState25: 14 }),
    step(3, [], { chomperState23: 8, chomperState24: 5, chomperState25: 2 }),
    position(3, 16, 16),
    step(8, [], { chomperState23: 9, chomperState24: 6, chomperState25: 6 }),
    position(3, 16, 20), step(2, [], { chomperState23: 2, chomperState24: 14, chomperState25: 11 })] },
  { id: "L3:only-closed-jaw-is-lethal", steps: [load(3), position(3, 5, 5),
    step(2, ["ArrowLeft"], { chomperState4: 2, playerAlive: true }),
    step(14, ["ArrowLeft"], { chomperState4: 1, playerAlive: true }),
    step(1, ["ArrowLeft"], { chomperState4: 130, chomperFrame4: 0, chomperSmeared4: true, strength: 0,
      playerAlive: true, playerCombatFrame: 178 }),
    step(1, [], { playerAlive: false, playerCombatFrame: 178 }),
    step(14, [], { chomperState4: 130, chomperFrame4: 0, chomperSmeared4: true, playerAlive: false, playerCombatFrame: 178 })] },
];

function gadgetTargets(level: number, room: number, block: number, type: number) {
  const bytes = levels[level - 1]!;
  const index = (room - 1) * 30 + block;
  if ((bytes[index]! & 31) !== type) throw new Error("Missing source gadget fixture.");
  const targets: string[] = [];
  for (let link = bytes[720 + index]!; link < 256; link++) {
    const location = bytes[1440 + link]!, map = bytes[1696 + link]!;
    if (location === 255) break;
    const targetRoom = ((location & 0x60) >> 5) | ((map & 0xe0) >> 3);
    const targetBlock = location & 31;
    const targetIndex = (targetRoom - 1) * 30 + targetBlock;
    if ((bytes[targetIndex]! & 31) === 4) targets.push(`${targetRoom}:${targetBlock}:${bytes[720 + targetIndex]}`);
    if (location & 0x80) break;
  }
  return targets.join(",");
}

if (gadgetTargets(7, 7, 27, 15) !== "7:22:1,7:25:2" ||
    gadgetTargets(7, 7, 24, 6) !== "7:22:1" ||
    gadgetTargets(10, 8, 28, 15) !== "8:29:2") throw new Error("Source gate links differ from the probe fixtures.");
const gatesAndPlates: Probe[] = [
  { id: "L7:raise-and-release", steps: [load(7), position(7, 7, 27),
    step(1, [], { plateTimer27: 5, gateState22: 238, gateState25: 0 }),
    step(46, [], { plateTimer27: 5, gateState25: 184 }),
    step(1, [], { gateState25: 238 }), position(7, 7, 20),
    step(3, [], { plateTimer27: 2, gateState25: 235 }),
    step(1, [], { plateTimer27: 1, gateState25: 234 }),
    step(46, [], { gateState25: 188 }), step(1, [], { gateState25: 187 }),
    step(187, [], { gateState25: 0 })] },
  { id: "L7:lower", steps: [load(7), position(7, 7, 24),
    step(1, [], { plateTimer24: 5, gateState22: 188 }), position(7, 7, 20),
    step(1, [], { gateState22: 148 }), step(1, [], { gateState22: 88 }),
    step(1, [], { gateState22: 8 }), step(1, [], { gateState22: 0, plateTimer24: 1 })] },
  { id: "L10:crushed-raise-plate", steps: [load(10), position(10, 8, 8),
    step(75, [], { shatteredLooseFloors: 1, gateState29: 255 }),
    step(60, [], { gateState29: 255 })] },
];

const guardBlueprint = (level: number, room: number) => {
  const bytes = levels[level - 1]!;
  return [2119, 2143, 2215].map(offset => bytes[offset + room - 1]).join(",");
};
const guardedExits = new Map([
  [4, { room: 24, stairs: 12, duel: 13, guard: "15,255,4" }],
  [10, { room: 8, stairs: 23, duel: 24, guard: "22,255,4" }],
]);
if (guardBlueprint(1, 3) !== "17,255,0" || guardBlueprint(2, 4) !== "10,0,1" ||
    (levels[0]![(15 - 1) * 30 + 22]! & 31) !== 22) throw new Error("Source sword or guard fixtures differ.");
const guardsAndCombat: Probe[] = [
  { id: "L1:sword-pickup", steps: [load(1), step(0, [], { hasSword: false }),
    position(1, 15, 22), step(30, ["Shift"], { hasSword: true, playerAlive: true })] },
  { id: "L1:unguarded-stab", steps: [load(1), position(1, 3, 16),
    step(0, [], { hasSword: false, guardMaxStrength: 3, guardStrength: 3, guardAlive: true }),
    step(100, [], { playerSword: 0, strength: 0, playerAlive: false, guardHits: 1 })] },
  { id: "L2:guard-parry", steps: [load(2), position(2, 4, 11),
    step(41, ["Shift"], { strength: 1, guardStrength: 3, guardBlocks: 1, playerHits: 0, playerAlive: true })] },
  { id: "L2:duel", steps: [load(2), position(2, 4, 12),
    step(1, ["Shift"], { hasSword: true, playerSword: 2, guardSword: 2, guardMaxStrength: 3 }),
    step(29, ["Shift"], { strength: 2, guardStrength: 2, playerHits: 1, guardHits: 1 }),
    step(90, ["Shift"], { strength: 2, guardStrength: 0, playerHits: 3, guardAlive: false, guardCombatFrame: 185 }),
    position(2, 5, 12), position(2, 4, 12), step(0, [], { guardStrength: 0, guardAlive: false })] },
];
const liveHud: Probe[] = [
  { id: "L1:level-clock", steps: [load(1), step(2, [], { hudElapsed: 2, hudMessage: "" }),
    step(1, [], { hudElapsed: 3, hudMessage: "Level 1", hudPlayerLit: 3, hudGuardLit: 0 }),
    step(20, [], { hudMessage: "60 minutes left" }), step(703, [], { hudElapsed: 726, hudMinutes: 59 }),
    step(3, ["Space"], { hudMessage: "59 minutes left" })] },
  { id: "L2:duel-meters", steps: [load(2), position(2, 4, 12),
    step(1, ["Shift"], { hudPlayerLit: 3, hudGuardLit: 3 }),
    step(29, ["Shift"], { hudPlayerLit: 2, hudGuardLit: 2 }),
    step(90, ["Shift"], { hudPlayerLit: 2, hudGuardLit: 0 })] },
  { id: "L1:continue", steps: [load(1), position(1, 3, 16),
    step(100, [], { hudMessage: "Press button to continue", hudPlayerLit: 0 }),
    step(1, ["Shift"], { level: 1, tick: 0, hudPlayerLit: 3 })] },
];

const combatArtSchema = z.object({ rules: z.record(z.string(), z.object({ value: z.string() })) });
const combatArt = combatArtSchema.parse(JSON.parse(readFileSync(path.join(salvaged, "combat-art.json"), "utf8"))).rules;
const frameDef = readFileSync(path.join(legacy, "01 POP Source/Source/FRAMEDEF.S"), "utf8");
const sourceNumber = (expression: string): number => expression.trim().split("+")
  .reduce((value, term) => value + (term.startsWith("$") ? Number.parseInt(term.slice(1), 16) : Number(term)), 0);
for (const [table, prefix, artTable] of [["ALTSET1", "guard", "CHTAB4.GD"], ["SWORDTAB", "sword", "CHTAB3"]]) {
  const sourceTable = frameDef.split(`\n${table}\n`)[1]?.split("*-------------------------------")[0];
  if (!sourceTable) throw new Error(`Missing ${table} in FRAMEDEF.S`);
  const rows = [...sourceTable.matchAll(/^:(\d+)\s+db\s+([^;\r\n]+)/gm)];
  if (!rows.length) throw new Error(`No source frames in ${table}`);
  for (const [, ref, bytes] of rows) {
    const [image, ...fields] = bytes!.split(",").map(sourceNumber);
    if (!image) continue;
    const [number, x, y, check] = fields;
    const expected = prefix === "guard" ? [x, y, number, check] : fields;
    const value = combatArt[`${prefix}.${ref}`]?.value.replace(":", "-");
    if (value !== [`${artTable}-${image & 127}`, ...expected].join(","))
      throw new Error(`Combat art does not match FRAMEDEF.S: ${table}:${ref}`);
  }
}
for (const [i, bytes] of levels.entries()) {
  const level = i + 1;
  for (let index = 0; index < 720; index++) {
    const room = Math.floor(index / 30) + 1, block = index % 30;
    const type = bytes[index]! & 31, modifier = bytes[720 + index]!;
    if (type === 11 && !(bytes[index]! & 32) && block < 10 &&
        (bytes[index + 10]! & 31) === 0 && (bytes[index + 20]! & 31) === 6 && !looseFloors.length) {
      looseFloors.push({ id: `L${level}:${room}:${block}`, steps: [load(level), position(level, room, block),
        step(9, [], { detachedLooseFloors: 0, fallingLooseFloors: 0 }),
        step(1, [], { detachedLooseFloors: 1, fallingLooseFloors: 1 }),
        step(8, [], { fallingLooseFloors: 1, shatteredLooseFloors: 0 }),
        step(1, [], { shatteredLooseFloors: 1 }),
        step(1, [], { fallingLooseFloors: 0, shatteredLooseFloors: 1 })] });
    }
    if (type !== 10 || modifier < 1 || modifier > 5 || potions.some(probe => probe.id === `effect-${modifier}`)) continue;
    const strength = modifier === 2 ? 4 : modifier === 5 ? 2 : 3;
    potions.push({ id: `effect-${modifier}`, steps: [load(level), position(level, room, block),
      step(20, ["Shift"], { lastPotion: modifier, consumedPotions: 1, strength: 3,
        maxStrength: 3, inverted: false, weightless: 0 }),
      step(1, ["Shift"], { consumedPotions: 1, strength, maxStrength: modifier === 2 ? 4 : 3,
        inverted: modifier === 4, weightless: modifier === 3 ? 200 : 0 }),
      ...(modifier === 3 ? [step(199, [], { weightless: 1 }), step(1, [], { weightless: 0, consumedPotions: 1 })] : [])] });
  }
  const targets = (room: number) => [...bytes.subarray(1952 + (room - 1) * 4, 1952 + room * 4)];
  for (let from = 1; from <= 24; from++) {
    targets(from).forEach((to, index) => {
      if (!to) return;
      const direction = directions[index]!;
      links.push({ id: `L${level}:${from}:${direction}:${to}`, steps: [load(level), position(level, from, 14),
        { op: "cut", args: direction, expect: { level, room: to } }] });
    });
  }
  const id = `L${level}→L${level + 1}`;
  if (level === 6) {
    const block = [...bytes.subarray(20, 30)].findIndex(tile => (tile & 31) === 0) + 20;
    if (block === 19) throw new Error("Plunge room has no open bottom tile.");
    exits.push({ id, steps: [load(level), position(level, 1, block), step(20, [], { level: 7 })] });
  } else if (level === 12) {
    const from = Array.from({ length: 24 }, (_, n) => n + 1).find(room => targets(room).includes(23));
    if (!from) throw new Error("Final room has no incoming cut.");
    const side = directions[targets(from).indexOf(23)];
    if (side !== "left" && side !== "right") throw new Error("Expected a horizontal final-room entry.");
    const edge = side === "left" ? 0 : 9;
    const block = [edge, edge + 10, edge + 20].find(index => (bytes[(from - 1) * 30 + index]! & 31) === 1);
    if (block === undefined) throw new Error("Final-room approach has no floor at the cut edge.");
    exits.push({ id, steps: [load(level), position(level, from, block),
      step(24, [side === "left" ? "ArrowLeft" : "ArrowRight"], { room: 23, nextLevel: 13 })] });
  } else {
    let route: { plate: number; room: number; block: number } | undefined;
    for (let plate = 0; plate < 720 && !route; plate++) {
      if (![5, 6, 15].includes(bytes[plate]! & 31)) continue;
      for (let link = bytes[720 + plate]!; link < 256; link++) {
        const location = bytes[1440 + link]!, map = bytes[1696 + link]!;
        const room = ((location & 0x60) >> 5) | ((map & 0xe0) >> 3);
        const block = location & 31;
        if (room && block < 30 && (bytes[(room - 1) * 30 + block]! & 31) === 16) {
          route = { plate, room, block };
          break;
        }
        if (location & 0x80) break;
      }
    }
    if (!route) throw new Error(`Level ${level} has no trigger linked to stairs.`);
    const guarded = guardedExits.get(level);
    if (guarded && (route.room !== guarded.room || route.block !== guarded.stairs ||
        guardBlueprint(level, route.room) !== guarded.guard ||
        (bytes[(route.room - 1) * 30 + guarded.duel]! & 31) !== 17))
      throw new Error(`Level ${level} guarded stair fixture differs from the source.`);
    exits.push({ id, steps: [load(level), position(level, Math.floor(route.plate / 30) + 1, route.plate % 30),
      step(120, []), ...(guarded ? [position(level, route.room, guarded.duel),
        step(180, ["Shift"], { playerAlive: true, guardAlive: false, guardStrength: 0 })] : []),
      position(level, route.room, route.block),
      step(1, ["ArrowUp"], { level, motion: "stairs" }),
      step(31, ["ArrowUp"], { level, motion: "stairs" }),
      step(1, ["ArrowUp"], { level: level + 1, tick: 0 }),
      step(62, ["ArrowUp"], { level: level + 1 })] });
  }
}
if (links.length !== 750 || exits.length !== 12) throw new Error("Incomplete source oracle.");
if (looseFloors.length !== 1 || potions.length !== 5) throw new Error("Incomplete object source oracle.");
const playbook = await loadPlaybook("projects/playbooks/apple2-6502-html5.yaml");
checkSpeakerBank(legacy, salvaged);
checkSkeletonSource(legacy, salvaged, levels[2]!); checkShadowSource(legacy, levels);
const frameProbes = { "room-cuts": links, "level-exits": exits, "loose-floors": looseFloors, potions,
  "gates-and-plates": gatesAndPlates, "guards-and-combat": guardsAndCombat, spikes, chompers, "live-hud": liveHud, "live-audio": audioCoverage(looseFloors[0]!.steps, load, position, step), skeleton: skeletonProbes, shadow: shadowProbes };
const scenarios = Object.keys(frameProbes).map(id => ({ id, steps: [] }));
const visual = referencesFile ? z.strictObject({
  scenarios: z.array(playbookSchema.shape.validate.shape.scenarios.element),
}).parse(JSON.parse(readFileSync(referencesFile, "utf8"))).scenarios : [];
const selected = [...playbook.validate.scenarios.filter(scenario => !scenario.composite?.reference || referencesFile), ...scenarios, ...visual];
if (new Set(selected.map(scenario => scenario.id)).size !== selected.length) throw new Error("Duplicate scenario id.");
const references = path.join(runDir, "references");
if (referencesFile) {
  mkdirSync(references);
  for (const scenario of [...playbook.validate.scenarios.filter(scenario => scenario.composite?.reference), ...visual]) {
    const reference = scenario.composite?.reference;
    if (!reference) throw new Error(`Visual scenario ${scenario.id} requires an independent reference PNG.`);
    copyFileSync(path.join(path.dirname(referencesFile), reference.file), path.join(references, reference.file));
  }
}
const runtime = "validator-browser";
const runner = new CrossplaneRunner({ runsRoot, runDir, runtime, images: playbook.agent.images });
const result = await runner.execute({ label: "source-traversal", runtime, prompt: "Deterministic room and exit traversal",
  budget: 1, timeoutSeconds: 300, copies: { build, salvaged, ...(referencesFile ? { references } : {}) },
  task: { kind: "validate", validate: { ...playbook.validate, scenarios: selected },
    scenarioIds: selected.map(scenario => scenario.id), frameProbes } });
const coverage = Object.fromEntries(Object.keys(frameProbes).map(id => {
  const receipts = JSON.parse(readFileSync(path.join(result.outputDir, `${id}.json`), "utf8")) as { passed: boolean }[];
  return [id, { passed: receipts.filter(receipt => receipt.passed).length, total: receipts.length }];
}));
const report = { passed: result.result.passed, visualScenarios: selected.filter(scenario => "composite" in scenario && scenario.composite?.reference).map(scenario => scenario.id), coverage };
writeFileSync(path.join(runDir, "coverage.json"), JSON.stringify(report, null, 2));
console.log(runDir, report);
if (!report.passed) process.exitCode = 1;
