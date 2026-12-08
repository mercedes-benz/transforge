// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readRunAssets, renderPrompt, renderPromptV2 } from "../src/agents/assets.ts";
import { appendCompileChecklist } from "../src/engine/legacy-repair-prompt.ts";

test("legacy checklist templates apply only to runs that recorded them", async () => {
  const assets = await readRunAssets(process.cwd(), path.resolve("playbooks/java-struts-to-spring-react.yaml"), "codex");
  const old = assets.filter(item => !item.path.endsWith("-v2.hbs"));
  for (const [name, data] of [
    ["generate-slice", { cachedDependencies: "cache <fixture>" }],
    ["patch-from-parity-diff", { cachedDependencies: "", failures: "fixture <failure>", rules: "fixture scope" }],
  ] as const) {
    const prior = await renderPrompt(name, data, old);
    assert.equal(await renderPromptV2(name, data, old), prior);
    const current = await renderPromptV2(name, data, assets);
    assert.ok(current.trimStart().startsWith(prior));
    assert.match(current, /Before returning:[\s\S]*instead of guessing/);
    assert.match(current, /Example: If /);
  }
  const compile = 'Fix compilation without changing behavior.\n["Missing <type>"]';
  assert.equal(await appendCompileChecklist(compile, old), compile);
  const repair = await appendCompileChecklist(compile, assets);
  assert.ok(repair.startsWith(compile + "\n\nBefore returning:"));
  assert.match(repair, /Example: If [\s\S]*instead of guessing/);
});
