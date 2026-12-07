// Tests file scoped repair.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { codexStepLimit } from "../images/shared/codex-telemetry.mjs";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { FakeAgent } from "../src/agents/agent.ts";
import { git, writeJson } from "../src/engine/fsutil.ts";
import { generateLegacyDraft } from "../src/engine/legacy-draft.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { planLegacyInventory } from "../src/engine/legacy-plan.ts";
import { fileScopedRepair } from "../src/engine/legacy-wave-repair.ts";
import { pinnedJavaRepairSite, publishSliceWorkspace, sparseSliceWorkspace } from "../src/engine/legacy-slice-workspace.ts";
import { tempDir } from "./helpers.ts";

const command = "backend/src/main/java/app/Edit.java";
const controller = "backend/src/main/java/entry/Controller.java";
const endpoint = "entry.Controller#handle/1";
const repair = { family: "conditional-lock", failures: [`Unwired Java endpoint: ${endpoint}. Claim mismatch.`],
  implicated: [controller], pinned: [command] };

test("file scoping requires repeated failures of the same pinned proof and survives a masked route check", async () => {
  const waves = tempDir("scoped-proof-history");
  const prior = (round: number, proofRepairs: object[], unwiredReasons: Record<string, string> = {}) =>
    writeJson(path.join(waves, `8-${round}.json`), { build: { passed: true }, proofRepairs, wiring: { java: { unwiredReasons } } });
  assert.deepEqual(await fileScopedRepair(waves, 8, 0, { ...repair, targeted: true }), [command]);
  await prior(0, [repair]);
  assert.equal(await fileScopedRepair(waves, 8, 1, repair), undefined);
  await prior(1, [repair]);
  assert.deepEqual(await fileScopedRepair(waves, 8, 2, repair), [command]);
  assert.equal(await fileScopedRepair(waves, 8, 2, { ...repair, pinned: [] }), undefined);
  assert.equal(await fileScopedRepair(waves, 8, 2, { ...repair, family: "svf-pdf" }), undefined);
  await prior(2, [repair]);
  await prior(3, [], { [endpoint]: "route" });
  assert.deepEqual(await fileScopedRepair(waves, 8, 4, repair), [command]);
  await prior(4, [], { "entry.Other#handle/1": "route" });
  assert.equal(await fileScopedRepair(waves, 8, 5, repair), undefined);
});

test("only pinned files are writable; any extra output rejects the whole patch", async () => {
  const target = tempDir("scoped-proof-target"), draft = tempDir("scoped-proof-draft"), context = tempDir("scoped-proof-context");
  git(target, ["init", "-q"]);
  const files = { [controller]: "package entry;\nimport app.Edit;\nclass Controller { Edit command; }",
    [command]: "package app; class Edit {}" };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(target, file)), { recursive: true });
    await writeFile(path.join(target, file), text);
  }
  git(target, ["add", "--", controller, command]);
  git(target, ["commit", "-qm", "fixture"]);
  assert.equal(await pinnedJavaRepairSite(target, controller, "legacy/src/app/Edit.java"), command);
  assert.equal(await pinnedJavaRepairSite(target, controller, "legacy/src/other/Edit.java"), undefined);
  const scope = await sparseSliceWorkspace(target, draft, new Set([command, controller]), true, { paths: new Set([command]), context });
  assert.equal(await readFile(path.join(context, controller), "utf8"), files[controller]);
  await assert.rejects(access(path.join(draft, controller)));
  await writeFile(path.join(draft, command), "package app; class Edit { boolean claim() { return true; } }");
  await mkdir(path.dirname(path.join(draft, controller)), { recursive: true });
  await writeFile(path.join(draft, controller), "class Wrong {}");
  await assert.rejects(publishSliceWorkspace(draft, target, scope), /outside.*allowlist/);
  assert.equal(await readFile(path.join(target, command), "utf8"), files[command]);
  assert.equal(git(target, ["status", "--porcelain"]), "");
});

test("file-scoped wave turns share the compile-only step cap, not its prompt", () => {
  assert.equal(codexStepLimit("enterprise-wave-72-patch-20-file-scoped"), 12);
  assert.equal(codexStepLimit("enterprise-wave-72-patch-20-compile-only"), 12);
  assert.equal(codexStepLimit("enterprise-wave-72-patch-20"), 8);
  assert.equal(codexStepLimit("enterprise-generate-72"), 16);
});

test("a replayed proof failure dispatches the pinned file and commits only that file", async () => {
  const run = tempDir("file-scoped-wave"), target = path.join(run, "target");
  const source = { path: "schema.xml", line: 1, text: '<database><table name="ITEM"/></database>' };
  const inventory = extractLegacyInventory([{ ...source, encoding: "utf-8" }], { errorCode: /^ERR\d+$/ });
  const { units } = planLegacyInventory(inventory, [{ id: "database", archetype: "data-migration", dependsOn: [] }]);
  const plan = { units, nodes: inventory.nodes, schema: { version: 1, sourceCommit: "a".repeat(40),
    tables: [{ name: "ITEM", source, columns: [{ name: "ID", type: "integer", primary: true, source }] }],
    sql: [], unresolved: [], sha256: "b".repeat(64) }, entryPoints: legacyEntryPoints(inventory, "a".repeat(40)) };
  await mkdir(path.join(run, "source"));
  await writeFile(path.join(run, "source", source.path), source.text);
  await writeJson(path.join(run, "inventory/units/1.json"), {
    id: units[0]!.id, status: "context-ready", maxContextTokens: 500,
    packets: [{ citations: [{ path: source.path, line: 1 }],
      sha256: createHash("sha256").update(JSON.stringify([source])).digest("hex") }],
  });
  await mkdir(target);
  git(target, ["init", "-q"]);
  git(target, ["commit", "--allow-empty", "-qm", "fixture"]);
  const agent = new FakeAgent(async (turn, index) => {
    if (index === 0) {
      for (const file of [command, controller]) {
        await mkdir(path.dirname(path.join(turn.cwd, file)), { recursive: true });
        await writeFile(path.join(turn.cwd, file), file === command ? "class Edit {}" : "class Controller {}");
      }
    } else if (index < 3) {
      assert.match(turn.prompt, /eight requests and eight tool calls/);
      assert.doesNotMatch(turn.label, /file-scoped/);
    } else {
      assert.equal(turn.label, "enterprise-wave-1-patch-2-file-scoped");
      assert.match(turn.prompt, /twelve requests and twelve tool calls/);
      assert.match(turn.prompt, /Write allowlist/);
      assert.match(turn.prompt, /case-insensitive owner/);
      await assert.rejects(access(path.join(turn.cwd, controller)));
      assert.equal(await readFile(path.join(turn.inputs!.candidate!, controller), "utf8"), "class Controller {}");
      await writeFile(path.join(turn.cwd, command), "class Edit { boolean claim() { return true; } }");
    }
    return "test";
  });
  const evidence = { ...repair, failures: [repair.failures[0] + " ".repeat(850) + "case-insensitive owner"] };
  await generateLegacyDraft({ run: async (_name, fn) => fn() }, agent, run, plan, [], async () => ({
    failures: [], patchable: false,
  }), { maxConvertIterations: 4 }, 40_000, undefined, undefined, undefined, async ({ round }) =>
    ({ failures: round < 3 ? evidence.failures : [], proofRepairs: round < 3 ? [evidence] : [], build: { passed: true } }));
  assert.equal(agent.turns.length, 4);
  assert.equal(git(target, ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]), command);
});
