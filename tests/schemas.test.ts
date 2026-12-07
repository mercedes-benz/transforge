// Tests schemas.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import { loadConversionRules, loadPlaybook, playbookSchema } from "../src/playbook/schema.ts";
import { convertPrompt } from "../src/engine/prompts.ts";
import { loadProject, projectSchema } from "../src/project/schema.ts";
import { resolveProject } from "../src/project/resolve.ts";
import { fakePlaybook, tempDir } from "./helpers.ts";

test("the shipped playbook and project data validate and resolve together", async () => {
  const playbook = await loadPlaybook("playbooks/apple2-6502-html5.yaml");
  const project = await loadProject("projects/pop.yaml");
  assert.deepEqual(playbook.salvage.categories.map(item => item.id), ["art", "animation", "gameplay", "levels", "composition", "framemap", "combat-art", "skeleton-art", "sound"]);
  const resolved = resolveProject(project, playbook);
  assert.equal(resolved.assetPolicy, "decoded-original");
  const starts = playbook.validate.scenarios.find(scenario => scenario.id === "source-level-starts")!;
  assert.deepEqual(starts.steps.filter(step => "loadLevel" in step && step.advance.ticks === 0).map(step => "loadLevel" in step ? step.loadLevel : null),
    Array.from({ length: 12 }, (_, index) => index + 1));
});

test("playbook cross-references are enforced", () => {
  const bad = structuredClone(fakePlaybook);
  bad.convert.slices[0]!.consumes = ["missing"];
  assert.throws(() => playbookSchema.parse(bad), /unknown category missing/);
  const unknownScenario = structuredClone(fakePlaybook);
  unknownScenario.convert.slices[0]!.scenarios = ["nope"];
  assert.throws(() => playbookSchema.parse(unknownScenario), /unknown scenario nope/);
});

test("converter receives the implementation rules declared by its slice", async () => {
  const file = "playbooks/apple2-6502-html5.yaml";
  const playbook = await loadPlaybook(file);
  const slice = playbook.convert.slices[0]!;
  assert.deepEqual(slice.ruleFiles, ["apple2/hires.mjs"]);
  const rules = await loadConversionRules(file, slice.ruleFiles!);
  assert.match(await convertPrompt(slice, [], [], [], rules), /### apple2\/hires\.mjs\n[\s\S]+export function decodeHgrNtsc\(/);
  assert.equal(playbook.convert.moduleLineLimit, 299);
  assert.match(await convertPrompt(slice, [], [], [], rules, playbook.convert.moduleLineLimit),
    /at or below 299 lines, including inherited modules\. Split oversized modules by subsystem/);
  const bad = structuredClone(playbook);
  bad.convert.slices[0]!.ruleFiles = ["../hires.mjs"];
  assert.throws(() => playbookSchema.parse(bad));
});

test("project data cannot name unknown categories, skip required ones or use decoded-original without approval", async () => {
  const playbook = playbookSchema.parse(fakePlaybook);
  const base = { name: "fake", source: { repo: "x", commit: "a".repeat(40) }, target: { repo: "t" }, salvage: { sources: { art: ["a.bin"], gameplay: ["b.asm"] } } };
  assert.equal(resolveProject(projectSchema.parse(base), playbook).assetPolicy, "original-recreation");
  assert.throws(() => resolveProject(projectSchema.parse({ ...base, salvage: { sources: { ...base.salvage.sources, video: ["v"] } } }), playbook), /does not define: video/);
  assert.throws(() => resolveProject(projectSchema.parse({ ...base, salvage: { sources: { art: ["a.bin"] } } }), playbook), /required categories: gameplay/);
  assert.throws(() => resolveProject(projectSchema.parse({ ...base, assetPolicy: "decoded-original" }), playbook), /requires assetPolicyApproval/);
  assert.equal(resolveProject(projectSchema.parse({ ...base, assetPolicy: "decoded-original", assetPolicyApproval: { by: "o", reason: "r" } }), playbook).assetPolicy, "decoded-original");
  assert.throws(() => projectSchema.parse({ ...base, salvage: { sources: { art: ["../x"] } } }), /dot segments/);
  const file = path.join(tempDir("yaml"), "p.yaml");
  writeFileSync(file, stringify(base));
  assert.equal((await loadProject(file)).name, "fake");
});
