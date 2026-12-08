// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readRunAssets } from "../src/agents/assets.ts";
import { legacyPromptFragment, legacyRepairScope } from "../src/engine/legacy-prompt-fragments.ts";

test("legacy prompt fragments retain exact bytes before and after template migration", async () => {
  const assets = await readRunAssets(process.cwd(), path.resolve("playbooks/java-struts-to-spring-react.yaml"), "codex");
  const old = assets.filter(item => !item.path.startsWith("prompts/legacy-"));
  const messages = JSON.stringify(["expected <type> & value"]);
  for (const [id, expected] of [
    ["legacy-npm-catalog", "Before changing npm dependencies, consult /work/input/contract/npm-catalog.txt and use only listed versions."],
    ["legacy-maven-plan", "Keep existing Maven dependencies when possible. Before adding or changing any Maven coordinate or version, consult /work/input/contract/maven-catalog.txt and use only listed entries. Read only relevant lines."],
    ["legacy-maven-repair", "Before changing Maven coordinates, consult only relevant lines of /work/input/contract/maven-catalog.txt."],
    ["legacy-compile-repair", "Fix compilation without changing behavior. Address only these compiler diagnostics:\n" + messages],
  ] as const) {
    assert.equal(await legacyPromptFragment(id, old, messages), expected);
    assert.equal(await legacyPromptFragment(id, assets, messages), expected);
  }
  for (const [id, expected, detail] of [
    ["legacy-revision-v2", "Follow /work/input/contract/nfr-revision.json for the revised rule and its playbook-owned interface.", ""],
    ["legacy-generation-batching-v2", "Aim for at most seven requests. Batch related source writes; do not reread instructions or files already inspected.", ""],
    ["legacy-wave-repair-rules-v2", "Preserve the existing architecture and locked requirements.", ""],
    ["legacy-wave-repair-rules-v2", "Preserve the existing architecture and locked requirements. Repair only the <specific> diagnostics in this packet.", "<specific>"],
  ] as const) {
    assert.equal(await legacyPromptFragment(id, old, detail), expected);
    assert.equal(await legacyPromptFragment(id, assets, detail), expected);
  }
  for (const [limit, writable] of [["eight", undefined], ["twelve", ["<file>"]]] as const) {
    const expected = '\nMounted candidate files: ["<file>"]\nRepair only diagnostics for this scope. Do not reconstruct missing existing files. ' +
      `Read only relevant lines and batch the edits; use at most ${limit} requests and ${limit} tool calls.` +
      (writable ? '\nWrite allowlist (all other output is rejected): ["<file>"]. ' +
        "Only these files are in /work/workspace. Other mounted candidate files are read-only under /work/input/candidate." : "");
    const allowed = writable ? [...writable] : undefined;
    assert.equal(await legacyRepairScope(old, ["<file>"], Boolean(writable), allowed), expected);
    assert.equal(await legacyRepairScope(assets, ["<file>"], Boolean(writable), allowed), expected);
  }
});
