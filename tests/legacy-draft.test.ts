// Tests legacy draft.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { BudgetedAgent, FakeAgent } from "../src/agents/agent.ts";
import { npmCacheCatalog, npmOfflineMiss, npmTarballVersions } from "../src/checks/npm-cache.ts";
import { git, writeJson } from "../src/engine/fsutil.ts";
import { applyGenerationBudget, plannedGenerationBudget, readGenerationBudget, remainingWavePatches } from "../src/engine/generation-budget.ts";
import { generateLegacyDraft } from "../src/engine/legacy-draft.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { planLegacyInventory } from "../src/engine/legacy-plan.ts";
import type { Stage } from "../src/engine/types.ts";
import { tempDir } from "./helpers.ts";

async function npmFixture(root: string) {
  const key = "make-fetch-happen:request-cache:https://registry.example/@scope/ui/-/ui-1.2.3.tgz";
  const hash = createHash("sha256").update(key).digest("hex");
  const file = path.join(root, "_cacache/index-v5", hash.slice(0, 2), hash.slice(2, 4), hash.slice(4));
  const entry = JSON.stringify({ key, integrity: "sha512-YQ==", time: 1, size: 1 });
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "\n" + createHash("sha1").update(entry).digest("hex") + "\t" + entry);
}

test("npm offline diagnostics list only package tarballs and report a missed scoped version", async () => {
  const cache = tempDir("npm-offline-catalog");
  await npmFixture(cache);
  assert.equal(await npmCacheCatalog(cache), "@scope/ui: 1.2.3");
  assert.equal(npmTarballVersions("make-fetch-happen:request-cache:https://registry.example/@scope/ui").size, 0);
  const miss = "npm error code ENOTCACHED\nnpm error request to https://registry.example/@scope/ui/-/ui-2.0.0.tgz failed: cache mode is 'only-if-cached'";
  assert.equal(await npmOfflineMiss(miss, cache),
    "npm offline cache is missing @scope/ui@2.0.0. Cached versions of this package: 1.2.3.");
  assert.equal(await npmOfflineMiss(miss), "npm offline cache is missing @scope/ui@2.0.0.");
  assert.equal(await npmOfflineMiss(miss.replace("ENOTCACHED", "SOMETHING_ELSE"), cache), undefined);
});

test("offline npm cache diagnostics work without npm on PATH", async () => {
  const cache = tempDir("npm-free-catalog");
  await npmFixture(cache);
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    'import { npmCacheCatalog } from "./src/checks/npm-cache.ts"; console.log(await npmCacheCatalog(process.argv[1]));',
    cache], { env: { PATH: "" }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "@scope/ui: 1.2.3");
});

test("a run budget increase preserves the original receipt and both turn caps", async () => {
  const run = tempDir("generation-budget-revision");
  const original = plannedGenerationBudget([100_000], 150_000, { perRunRawTokens: 80_000_000, perTurnRawCeiling: 600_000 });
  const receipt = path.join(run, "receipts", "generation-budget.json");
  await mkdir(path.dirname(receipt), { recursive: true });
  await writeJson(receipt, original);
  const updated = { ...original, perRunRawTokens: 150_000_000 };
  await assert.rejects(applyGenerationBudget(run, original, { ...updated, perTurnRawTokens: 700_000 }), /turn caps/);
  await assert.rejects(applyGenerationBudget(run, original, { ...updated, perTurnUncachedTokens: 160_000 }), /turn caps/);
  assert.deepEqual(await applyGenerationBudget(run, original, updated), updated);
  assert.deepEqual(await applyGenerationBudget(run, original, updated), updated);
  assert.deepEqual(JSON.parse(await readFile(receipt, "utf8")), original);
  assert.deepEqual(await readGenerationBudget(run), updated);
  await writeJson(path.join(path.dirname(receipt), "101-wave-patch.json"), { runTotalRawTokens: 19_000_000 });
  assert.equal(await remainingWavePatches(run, updated, 40_000_000), 2);
  assert.equal(await remainingWavePatches(run, updated, 130_000_000), 1);
  assert.equal(await remainingWavePatches(run, updated, 131_000_000), 0);
  await assert.rejects(applyGenerationBudget(run, original, { ...updated, perRunRawTokens: 151_000_000 }), /configured revision/);
  await writeJson(receipt, { ...original, estimatedRawTokens: 100_001 });
  await assert.rejects(readGenerationBudget(run), /binding/);
});

test("enterprise draft consumes frozen units in order and hands isolated failures to the secondary patch turn", async t => {
  const run = tempDir("enterprise-draft");
  const cache = path.join(run, "maven");
  const artifact = path.join(cache, "commons-codec/commons-codec/1.17.1");
  await mkdir(artifact, { recursive: true });
  for (const extension of ["pom", "jar"]) await writeFile(path.join(artifact, `commons-codec-1.17.1.${extension}`), "");
  const oldCache = process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE;
  const npmCache = path.join(run, "npm");
  await npmFixture(npmCache);
  const oldNpmCache = process.env.TF4_VERIFY_NPM_OFFLINE_CACHE;
  process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE = cache;
  process.env.TF4_VERIFY_NPM_OFFLINE_CACHE = npmCache;
  t.after(() => {
    if (oldCache === undefined) delete process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE;
    else process.env.TF4_VERIFY_MAVEN_OFFLINE_CACHE = oldCache;
    if (oldNpmCache === undefined) delete process.env.TF4_VERIFY_NPM_OFFLINE_CACHE;
    else process.env.TF4_VERIFY_NPM_OFFLINE_CACHE = oldNpmCache;
  });
  const target = path.join(run, "target");
  await mkdir(target);
  git(target, ["init", "-q"]);
  await mkdir(path.join(target, "backend/src"), { recursive: true });
  await writeFile(path.join(target, "backend/src/Unrelated.java"), "class Unrelated {}");
  git(target, ["add", "--", "backend/src/Unrelated.java"]);
  git(target, ["commit", "-m", "fixture"]);
  const source = { path: "schema.xml", line: 1, text: '<database><table name="ITEM"/></database>' };
  const inventory = extractLegacyInventory([{ ...source, encoding: "utf-8" }], { errorCode: /^ERR\d+$/ });
  const { units } = planLegacyInventory(inventory, [{ id: "database", archetype: "data-migration", dependsOn: [] }]);
  const table = { name: "ITEM", source, columns: [{ name: "ID", type: "integer", primary: true, source }] };
  const plan = { units, nodes: inventory.nodes, schema: { version: 1, sourceCommit: "a".repeat(40),
    tables: [table], sql: [], unresolved: [], sha256: "b".repeat(64) },
    entryPoints: legacyEntryPoints(inventory, "a".repeat(40)) };
  await mkdir(path.join(run, "source"));
  await writeFile(path.join(run, "source", source.path), source.text);
  await writeFile(path.join(run, "source", "unrelated.xml"), "<database/>");
  await writeJson(path.join(run, "inventory/units/1.json"), {
    id: units[0]!.id, status: "context-ready", maxContextTokens: 500,
    packets: [{ citations: [{ path: source.path, line: 1 }],
      sha256: createHash("sha256").update(JSON.stringify([source])).digest("hex") }],
  });
  const stage: Pick<Stage, "run"> = { run: async (name, fn) => {
    if (name === "enterprise:generate:1") await fn();
    return fn();
  } };
  const rule = { id: "reports", mode: "twin-mock" as const, spec: "headless-pdf", banLegacyLibs: [] };
  const packet = { sha256: "e".repeat(64), rule, interface: { protocol: "svf-pdf-v1", endpoint: "/v1/render" } as const };
  let provisioned = false;
  const agent = new FakeAgent(async (turn, index) => {
    assert.equal(provisioned, true);
    assert.match(turn.prompt, /nfr-revision\.json/);
    assert.deepEqual(JSON.parse(await readFile(path.join(turn.inputs!.contract!, "nfr-revision.json"), "utf8")), packet);
    assert.equal(path.dirname(turn.cwd), path.join(run, "enterprise-drafts"));
    assert.equal(turn.modelSlot, index === 0 ? "primary" : "secondary");
    const backend = path.join(turn.cwd, "backend");
    if (index === 0) {
      assert.match(turn.prompt, /\/work\/input\/contract\/npm-catalog\.txt/);
      assert.equal(await readFile(path.join(turn.inputs!.contract!, "npm-catalog.txt"), "utf8"), "@scope/ui: 1.2.3");
      assert.match(turn.prompt, /\/work\/input\/contract\/maven-catalog\.txt/);
      assert.doesNotMatch(turn.prompt, /commons-codec/);
      assert.equal(await readFile(path.join(turn.inputs!.contract!, "maven-catalog.txt"), "utf8"), "commons-codec:commons-codec: 1.17.1");
      const { work: [packet], rules } = JSON.parse(await readFile(path.join(turn.inputs!.contract!, "units.json"), "utf8"));
      assert.deepEqual(rules, [rule]);
      assert.equal(packet.unit.id, units[0]?.id);
      assert.deepEqual(packet.context, [source]);
      assert.equal(await readFile(path.join(turn.inputs!.legacy!, source.path), "utf8"), source.text);
      await assert.rejects(access(path.join(turn.inputs!.legacy!, "unrelated.xml")));
      assert.deepEqual(packet.evidence.tables, [{ ...table, columnFields: ["name", "type", "primary", "foreign", "source"],
        columns: [["ID", "integer", true, null, 1]] }]);
      await mkdir(backend);
      await mkdir(path.join(backend, "src"));
      await writeFile(path.join(backend, "src/Item.java"), "class Item {}");
    } else {
      assert.match(turn.prompt, /\/work\/input\/contract\/npm-catalog\.txt/);
      assert.equal(await readFile(path.join(turn.inputs!.contract!, "npm-catalog.txt"), "utf8"), "@scope/ui: 1.2.3");
      assert.match(turn.prompt, index === 1 ? /Wave build failed/ : /Forbidden resolved dependencies: legacy/);
      if (index === 1) {
        assert.doesNotMatch(turn.prompt, /commons-codec/);
        assert.match(turn.prompt, /at most eight requests and eight tool calls/);
        assert.equal(await readFile(path.join(turn.inputs!.contract!, "maven-catalog.txt"), "utf8"), "commons-codec:commons-codec: 1.17.1");
        assert.equal(await readFile(path.join(backend, "src/Item.java"), "utf8"), "class Item {}");
        await assert.rejects(access(path.join(backend, "src/Unrelated.java")));
      } else assert.match(turn.prompt, /commons-codec:commons-codec: 1\.17\.1/);
    }
    await writeFile(path.join(backend, "fixture.txt"), String(index));
    return "fixture";
  });
  const retained: { step: string; sha: string; ref: string }[] = [];
  const verdict = await generateLegacyDraft({ ...stage, async retainCandidate(step, sha) {
    const receipt = { sha, ref: `refs/heads/tf4/fixture-candidates/${step}` };
    retained.push({ ...receipt, step });
    return receipt;
  } }, agent, run, plan, [], async (round, buildDir) => {
    assert.equal(retained.at(-1)?.step, `verify-${round}`);
    assert.equal(await readFile(path.join(target, "backend/fixture.txt"), "utf8"), String(round + 1));
    assert.equal(await readFile(path.join(buildDir, "backend/fixture.txt"), "utf8"), String(round + 1));
    return round === 0 ? { failures: ["Forbidden resolved dependencies: legacy."], patchable: true } : { failures: [], patchable: false };
  }, { maxConvertIterations: 2 }, 40_000, undefined, undefined, undefined, async wave => {
    assert.equal(wave.throughSlice, 1);
    assert.deepEqual([...wave.completedUnits], [units[0]!.id]);
    assert.equal(wave.candidateSha, git(target, ["rev-parse", "HEAD"]));
    assert.equal(retained.at(-1)?.sha, wave.candidateSha);
    assert.equal(retained.at(-1)?.step, `wave-1-verify-${wave.round}`);
    return { failures: wave.round === 0 ? ["Wave build failed."] : [],
      implicated: ["backend/src/Item.java", "backend/fixture.txt"] };
  }, { rules: [rule], packet, provision: async () => { provisioned = true; } });
  assert.deepEqual(verdict.failures, []);
  const waveReceipt = JSON.parse(await readFile(path.join(run, "inventory/generation-slices/waves/1-0.json"), "utf8"));
  assert.deepEqual(waveReceipt.frozenCandidate, { sha: retained[0]?.sha, ref: retained[0]?.ref });
  assert.equal(agent.turns.length, 3);
  assert.equal(new Set(agent.turns.map(turn => turn.cwd)).size, 3);
  assert.equal(await readFile(path.join(agent.turns[0]!.cwd, "backend/fixture.txt"), "utf8"), "0");
  const receipt = JSON.parse(await readFile(path.join(run, "inventory/generation-slices/1.json"), "utf8"));
  assert.equal(receipt.status, "generated");
  assert.equal(receipt.usage.rawTokens, 100);
  assert.equal(git(target, ["rev-parse", "HEAD~2"]), receipt.commit);
  assert.deepEqual(JSON.parse(await readFile(path.join(run, "inventory/generation-slices/waves/1-0.json"), "utf8")).failures,
    ["Wave build failed."]);
  const head = git(target, ["rev-parse", "HEAD"]);
  const noOpPatch = new FakeAgent(async () => "no changes");
  const replay = { run: async <T>(name: string, fn: () => Promise<T>) =>
    name === "enterprise:generate:1" ? receipt.commit as T : fn() };
  await assert.rejects(generateLegacyDraft(replay, noOpPatch, run, plan, [],
    async () => { throw new Error("unexpected gate"); }, { maxConvertIterations: 2 }, 40_000, undefined, undefined, undefined,
    async () => ({ failures: ["Wave still fails."], implicated: ["backend/src/Item.java"] })),
  /Wave through slice 1 failed its build or static gates/);
  assert.equal(noOpPatch.turns.length, 1);
  assert.equal(git(target, ["rev-parse", "HEAD"]), head);
  const compilation = [{ file: "backend/src/Item.java", message: "backend/src/Item.java:1:1: cannot find symbol" }];
  const compileAgent = new FakeAgent(async turn => {
    assert.equal(turn.label, "enterprise-wave-1-patch-0-compile-only");
    assert.match(turn.prompt, /Fix compilation without changing behavior/);
    assert.match(turn.prompt, /at most twelve requests and twelve tool calls/);
    assert.match(turn.prompt, /cannot find symbol/);
    assert.doesNotMatch(turn.prompt, /NFR|maven-catalog|proof gate/);
    assert.equal(turn.inputs, undefined);
    assert.deepEqual(await readdir(path.join(turn.cwd, "backend")), ["src"]);
    assert.deepEqual(await readdir(path.join(turn.cwd, "backend/src")), ["Item.java"]);
    return "no changes";
  });
  const rounds: number[] = [];
  await generateLegacyDraft(replay, compileAgent, run, plan, [],
    async () => ({ failures: [], patchable: false }), { maxConvertIterations: 2 }, 40_000, undefined, undefined, undefined,
    async wave => {
      rounds.push(wave.round);
      return wave.round === 0 ? { failures: ["proof gate failed", compilation[0]!.message],
        implicated: ["backend/src/Unrelated.java", "backend/fixture.txt"], compilation } : { failures: [] };
    }, { rules: [rule], packet, provision: async () => {} });
  assert.deepEqual(rounds, [0, 1]);
  assert.equal(compileAgent.turns.length, 1);
  const noOp = new FakeAgent(async () => "no changes");
  await assert.rejects(generateLegacyDraft({ run: async (_name, fn) => fn() }, noOp, run, plan, [],
    async () => { throw new Error("unexpected gate"); }, { maxConvertIterations: 1 }, 40_000),
  /did not generate or modify any source files/);
  assert.equal(git(target, ["rev-parse", "HEAD"]), head);
  await assert.rejects(access(path.join(run, "inventory/generation-slices/2.json")));
  await writeFile(path.join(target, "backend/src/Lock.java"), "class Lock {}");
  await writeFile(path.join(target, "backend/src/Report.java"), "class Report {}");
  git(target, ["add", "--", "backend/src/Lock.java", "backend/src/Report.java"]);
  git(target, ["commit", "-qm", "proof repair fixture"]);
  const proofRepairs = [
    { family: "conditional-lock", failures: ["Lock diagnostic"], implicated: ["backend/src/Lock.java"] },
    { family: "svf-pdf", failures: ["Report diagnostic"], implicated: ["backend/src/Report.java"] },
  ];
  const stages: string[] = [];
  const proofAgent = new FakeAgent(async (turn, index) => {
    const own = proofRepairs[index]!, other = proofRepairs[1 - index]!;
    assert.ok(turn.prompt.includes(own.failures[0]!));
    assert.ok(!turn.prompt.includes(other.failures[0]!));
    await access(path.join(turn.cwd, own.implicated[0]!));
    await assert.rejects(access(path.join(turn.cwd, other.implicated[0]!)));
    return "no changes";
  });
  const boundedProofAgent = new BudgetedAgent({ run: async turn => {
    const result = await proofAgent.run(turn);
    return { ...result, stoppedForStepLimit: proofAgent.turns.length === 1 };
  } }, path.join(run, "proof-budget-receipts"), { perRunRawTokens: 40_000, perTurnRawTokens: 40_000 });
  await generateLegacyDraft({ run: async (name, fn) => { stages.push(name); return replay.run(name, fn); } },
    boundedProofAgent, run, plan, [], async () => ({ failures: [], patchable: false }), { maxConvertIterations: 2 }, 40_000,
    undefined, undefined, undefined, async wave => wave.round === 0 ?
      { failures: ["Lock diagnostic", "Report diagnostic"], proofRepairs } : { failures: [] });
  assert.equal(proofAgent.turns.length, 2);
  assert.deepEqual(stages.filter(name => name.includes(":patch:")), [
    "enterprise:wave:1:patch:0:conditional-lock", "enterprise:wave:1:patch:0:svf-pdf",
  ]);
});
