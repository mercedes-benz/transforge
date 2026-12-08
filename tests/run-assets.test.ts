// Tests run assets.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { loadTwinPlaybook } from "../modules/twin-browser-api/playbook.ts";
import { recordRunAssets, runAssetReceipt } from "../src/agents/asset-receipt.ts";
import { agentDefinitions, readRunAssets, renderPrompt, validatePlaybookSkill, withStructuredSkills } from "../src/agents/assets.ts";
import { projectedAssets } from "../src/agents/mount-assets.ts";
import { convertPrompt, salvagePrompt } from "../src/engine/prompts.ts";
import { loadTwinProject, twinPrompt } from "../src/engine/twin-generation.ts";
import { loadPlaybook } from "../src/playbook/schema.ts";

const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const playbookFile = path.resolve("playbooks/apple2-6502-html5.yaml");

test("versioned salvage and convert prompts match the pre-migration bytes", async () => {
  const playbook = await loadPlaybook(playbookFile);
  const salvage = await Promise.all(playbook.salvage.categories.flatMap(category => [
    salvagePrompt(category, [], []), salvagePrompt(category, ["src & file"], ["fix <here>"], ["peer/art<0>.json"]),
  ]));
  const convert = await Promise.all(playbook.convert.slices.flatMap(slice => [
    convertPrompt(slice, [], []), convertPrompt(slice, ["summary >"], ["fix & retry"], ["observe <"], ["const x = 1;"], 299),
  ]));
  assert.equal(digest(JSON.stringify(salvage)), "d59b1262f244acd2fdb33cc1b700cc42b17564a2a93d712e185b0178936028ef");
  assert.equal(digest(JSON.stringify(convert)), "87336e57ba7203a0c08399967fd01770ea88580964729012873ccf7e3076af6a");
  const twin = await loadTwinPlaybook("playbooks/openmrs-to-spring-boot-react.yaml");
  const project = await loadTwinProject("projects/openmrs.yaml");
  const generation = twin.generation;
  assert.ok(generation);
  const prompts = await Promise.all(generation.outputs.map(output => twinPrompt(twin.title, generation, project, output)));
  assert.equal(digest(JSON.stringify(prompts)), "d56b9c7222ec80e15e58f176ca9cd2f24904675262796117d99a2724bdd43ef7");
  assert.equal(await renderPrompt("documentation", { outcomes: '{"check":"<exact>"}' }),
    'Summarize these verified outcomes in one paragraph. Do not add any claims about unmeasured parity.\n{"check":"<exact>"}');
  await assert.rejects(renderPrompt("documentation", {}), /not defined/);
});

test("only the selecting playbook adds the Java migration skill", async () => {
  const repo = process.cwd();
  const java = await readRunAssets(repo, path.resolve("playbooks/java-struts-to-spring-react.yaml"), "codex");
  const skill = java.find(item => item.path === "skills/java-migration.md");
  assert.ok(skill);
  assert.match(skill.contents, /^---\nname: java-migration\ndescription: .+\ntrigger: .+\n---/);
  assert.ok(projectedAssets("java-test", "turn", java, "prompt").items.some(item => item.path === skill.path));
  assert.match(withStructuredSkills("turn", java), /# Java migration[\s\S]*\n\nturn$/);
  for (const id of ["source-fidelity-v2", "java-migration", "dependency-pinning", "api-wiring", "verification-evidence", "escalation"]) {
    const entry = java.find(item => item.path === `skills/${id}.md`);
    assert.ok(entry, id);
    validatePlaybookSkill(entry.contents, id);
  }
  assert.throws(() => validatePlaybookSkill(skill.contents, "different-id"), /metadata must match/);
  assert.throws(() => validatePlaybookSkill(skill.contents.replace("Example:", "Note:"), "java-migration"), /Stop when unsure/);
  const other = await readRunAssets(repo, playbookFile, "codex");
  assert.ok(!other.some(item => item.path === skill.path));
  assert.equal(withStructuredSkills("turn", other), "turn");
});

test("the Postgres receipt preserves exact bytes and supplies one shared asset map per run", async () => {
  const repo = process.cwd();
  const configurations = await agentDefinitions(repo);
  assert.deepEqual(configurations.filter(agent => agent.image).map(agent => agent.id), ["claude", "codex"]);
  const assets = await readRunAssets(repo, playbookFile, "codex");
  for (const item of assets) {
    const bytes = await readFile(path.join(repo, item.path));
    assert.equal(digest(bytes), item.sha256);
    assert.equal(item.contents, bytes.toString("utf8"));
  }
  const id = `assets-fixture-${Date.now()}`;
  assert.deepEqual(await recordRunAssets(id, assets), assets);
  assert.deepEqual(await recordRunAssets(id, []), assets, "a replay cannot overwrite the original receipt");
  assert.deepEqual(await runAssetReceipt(id), assets);
  const first = projectedAssets(id, "tf4-turn-001", assets, "first rendered prompt");
  const second = projectedAssets(id, "tf4-turn-002", assets, "second rendered prompt");
  assert.equal(first.name, second.name);
  assert.ok(first.items.some(item => item.path === "agent/codex.yaml"));
  assert.ok(first.items.some(item => item.path === "skills/source-fidelity.md"));
  assert.deepEqual(first.items.find(item => item.path === "prompts/prompt.md"),
    { key: "prompt-tf4-turn-001", path: "prompts/prompt.md" });
  assert.equal(first.data["prompt-tf4-turn-001"], "first rendered prompt");
  assert.equal(second.data["prompt-tf4-turn-002"], "second rendered prompt");
});
