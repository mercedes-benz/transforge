// Tests enterprise generation diagnostics, budgets, and evidence.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { dependencyNames, mavenMirrorSettings, offlineMavenMiss } from "../images/shared/enterprise-build.mjs";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { BudgetedAgent, BudgetExceeded } from "../src/agents/agent.ts";
import { buildDiagnostics, compilerDiagnostics } from "../src/checks/build-diagnostics.ts";
import { cachedMavenVersions, mavenCacheCatalog } from "../src/checks/maven-cache.ts";
import { git, writeJson } from "../src/engine/fsutil.ts";
import { plannedGenerationBudget } from "../src/engine/generation-budget.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { legacySlices } from "../src/engine/legacy-slices.ts";
import { publishSliceWorkspace, sparseSliceWorkspace } from "../src/engine/legacy-slice-workspace.ts";
import { tempDir } from "./helpers.ts";

test("wave build diagnostics keep only bounded, candidate-relative compiler and Maven errors", () => {
  const compiler = "[ERROR] /work/source/backend/src/Item.java:[15,7] cannot find symbol";
  const maven = "[ERROR] Failed to execute goal org.example:compiler:1.0:compile on project backend: Could not fetch https://example.invalid/internal";
  assert.deepEqual(buildDiagnostics(`[INFO] noise\n${compiler}\n${compiler}\n${maven}\n[ERROR] /work/source/backend/../secret.java:[1,2] hidden`, true), [
    { file: "backend/src/Item.java", message: "backend/src/Item.java:15:7: cannot find symbol" },
    { file: "backend/pom.xml", message: "backend/pom.xml: org.example:compiler:1.0:compile: Could not fetch [URL omitted]" },
  ]);
  assert.deepEqual(buildDiagnostics("src/api.ts(4,5): error TS1005: ';' expected.", false), [
    { file: "web/src/api.ts", message: "web/src/api.ts:4:5: error TS1005: ';' expected." },
  ]);
  assert.equal(buildDiagnostics(Array.from({ length: 30 }, (_, i) =>
    `[ERROR] backend/src/Item.java:[${i},1] ${"x".repeat(500)}`).join("\n"), true).length, 16);
  assert.deepEqual(compilerDiagnostics(`[ERROR] COMPILATION ERROR :\n${compiler}\n${maven}`, "Maven package"),
    [{ file: "backend/src/Item.java", message: "backend/src/Item.java:15:7: cannot find symbol" }]);
  assert.deepEqual(compilerDiagnostics(maven, "Maven package"), []);
  assert.deepEqual(compilerDiagnostics("src/api.ts(4,5): error TS1005: ';' expected.", "npm build"),
    [{ file: "web/src/api.ts", message: "web/src/api.ts:4:5: error TS1005: ';' expected." }]);
});

test("enterprise slices visit an entry point's dependencies first and split oversized cited packets before dispatch", async () => {
  const run = tempDir("enterprise-slices");
  await mkdir(path.join(run, "source"));
  const source = { path: "fixture.txt", line: 1, text: "x".repeat(1_000) };
  await writeFile(path.join(run, "source", source.path), [source.text, source.text].join("\n"));
  const inventory = extractLegacyInventory([], { errorCode: /^ERR\d+$/ });
  const dependency = { id: "table", track: "db", kind: "table" as const, dependsOn: [] };
  const root = { id: "action", track: "api", kind: "action" as const, dependsOn: [dependency.id] };
  const entryPoints = { ...legacyEntryPoints(inventory, "a".repeat(40)),
    actions: [{ unit: root.id } as ReturnType<typeof legacyEntryPoints>["actions"][number]] };
  const citations = [source, { ...source, line: 2 }];
  for (const [index, unit] of [root, dependency].entries()) await writeJson(path.join(run, `inventory/units/${index + 1}.json`), {
    id: unit.id, status: "context-ready", maxContextTokens: 3_000,
    packets: [{ citations: citations.map(({ path, line }) => ({ path, line })),
      sha256: createHash("sha256").update(JSON.stringify(citations)).digest("hex") }],
  });
  const nodes = [root, dependency].map(unit => ({ id: unit.id, kind: unit.kind, name: unit.id,
    citations: citations.map(({ path, line }) => ({ path, line })) }));
  const plan = { units: [root, dependency], nodes, entryPoints };
  const result = await legacySlices(run, plan, [], undefined, "fixture prompt", 20_000);
  assert.deepEqual(result.flatMap(slice => slice.input.work.map(packet => [packet.unit.id, packet.packet, packet.anchor])), [
    ["table", 1, "action"], ["table", 2, "action"], ["action", 1, "action"], ["action", 2, "action"],
  ]);
  assert.ok(result.every(slice => slice.estimatedRawTokens <= 12_000));
  assert.deepEqual(await legacySlices(run, plan, [], undefined, "fixture prompt", 20_000), result);
  const requiredApi = Array.from({ length: 50 }, (_, i) => ({ file: `web/src/api/${i}.ts`, exportName: `invoke${i}`, route: `/api/${i}` }));
  const screens = [{ unit: root.id, file: "web/src/screens/screen.tsx", exportName: "Screen", requiredApi }];
  const screenPlan = { ...plan, entryPoints: { ...entryPoints, actions: [], screens } };
  const screenSlices = await legacySlices(run, screenPlan, [], undefined, "fixture prompt", 20_000);
  const wiring = screenSlices.flatMap(slice => slice.input.work.filter(packet => packet.phase === "wiring"));
  assert.ok(wiring.length > 1);
  assert.deepEqual(wiring.flatMap(({ entryPoint }) => entryPoint && "requiredApi" in entryPoint ? entryPoint.requiredApi : []), requiredApi);
  assert.ok(screenSlices.every(slice => slice.estimatedRawTokens <= 12_000));
});

test("the generation budget adds configured headroom and enforces the remaining allowance after restart", async () => {
  const budget = plannedGenerationBudget([91_000, 92_001], 150_000, { headroomPercent: 20 });
  assert.deepEqual(budget, { sliceCount: 2, estimatedRawTokens: 183_001, headroomPercent: 20,
    perRunRawTokens: 219_602, perTurnRawTokens: 150_000 });
  assert.deepEqual(plannedGenerationBudget([91_000, 92_001], 150_000, { perRunRawTokens: 80_000_000 }),
    { sliceCount: 2, estimatedRawTokens: 183_001, perRunRawTokens: 80_000_000, perTurnRawTokens: 150_000 });
  const root = tempDir("generation-budget");
  const limits: number[] = [];
  const inner = { async run(_turn: unknown, limit: { perTurnRawTokens: number }) {
    limits.push(limit.perTurnRawTokens);
    return { lastMessage: "", usage: { inputTokens: 110_000, outputTokens: 0, rawTokens: 110_000 } };
  } };
  const turn = { label: "enterprise-generate-1", cwd: root, prompt: "" };
  await new BudgetedAgent(inner, root, budget).run(turn, { perTurnRawTokens: 0 });
  const resumed = new BudgetedAgent(inner, root, budget);
  await assert.rejects(resumed.run({ ...turn, label: "enterprise-generate-2" }), BudgetExceeded);
  assert.deepEqual(limits, [150_000, 109_602]);
  const receipt = JSON.parse(await readFile(path.join(root, "002-enterprise-generate-2.json"), "utf8"));
  assert.equal(receipt.perRunRawTokens, 219_602);
  assert.equal(receipt.stoppedForBudget, true);
  assert.equal(receipt.runTotalRawTokens, 220_000);
});

test("slice budgets cap uncached input plus output separately while charging raw run usage", async () => {
  const receipts = tempDir("split-budget");
  const limits = plannedGenerationBudget([84_388], 150_000, { perRunRawTokens: 800_000, perTurnRawCeiling: 600_000 });
  const agent = new BudgetedAgent({ run: async (_, cap) => {
    assert.deepEqual(cap, { perTurnRawTokens: 600_000, perTurnUncachedTokens: 150_000 });
    return { lastMessage: "", usage: { inputTokens: 252_009, cachedInputTokens: 181_385, outputTokens: 6961, rawTokens: 258_970 } };
  } }, receipts, limits);
  await agent.run({ label: "slice", prompt: "", cwd: receipts }, { perTurnRawTokens: 150_000 });
  const record = JSON.parse(await readFile(path.join(receipts, "001-slice.json"), "utf8"));
  assert.equal(record.uncachedTokens, 77_585);
  assert.equal(record.runTotalRawTokens, 258_970);
  for (const usage of [{ inputTokens: 200_000, cachedInputTokens: 49_000, outputTokens: 1, rawTokens: 200_001 },
    { inputTokens: 600_000, cachedInputTokens: 599_000, outputTokens: 1, rawTokens: 600_001 }]) {
    const breaker = new BudgetedAgent({ run: async () => ({ lastMessage: "", usage }) }, tempDir("split-breaker"), limits);
    await assert.rejects(breaker.run({ label: "slice", prompt: "", cwd: receipts }), BudgetExceeded);
  }
});

test("a sparse slice can use shared and related files but cannot overwrite unseen files", async () => {
  const target = tempDir("slice-target"), draft = tempDir("slice-draft");
  await mkdir(path.join(target, "backend/src"), { recursive: true });
  await writeFile(path.join(target, "backend/pom.xml"), "<project/>");
  await writeFile(path.join(target, "backend/src/Dependency.java"), "class Dependency {}");
  await writeFile(path.join(target, "backend/src/Independent.java"), "class Independent {}");
  git(target, ["init", "-q"]);
  git(target, ["add", "backend"]);
  git(target, ["commit", "-qm", "fixture"]);
  const scope = await sparseSliceWorkspace(target, draft, new Set(["backend/src/Dependency.java"]));
  assert.equal(await readFile(path.join(draft, "backend/pom.xml"), "utf8"), "<project/>");
  await access(path.join(draft, "backend/src/Dependency.java"));
  await assert.rejects(access(path.join(draft, "backend/src/Independent.java")));
  await writeFile(path.join(draft, "backend/src/Dependent.java"), "class Dependent {}");
  await publishSliceWorkspace(draft, target, scope);
  assert.equal(await readFile(path.join(target, "backend/src/Independent.java"), "utf8"), "class Independent {}");
  await writeFile(path.join(draft, "backend/src/Independent.java"), "class Collision {}");
  await assert.rejects(publishSliceWorkspace(draft, target, scope), /unrelated candidate file/);
});

test("sparse wave patches receive existing Java imports and build context without pulling unrelated files", async () => {
  const target = tempDir("patch-target"), draft = tempDir("patch-draft");
  const root = "backend/src/main/java/";
  const files = {
    "backend/pom.xml": "<project/>",
    "web/package.json": "{}",
    [root + "api/Handler.java"]: "package api;\nimport svc.Service;\nclass Handler {}",
    [root + "svc/Service.java"]: "package svc;\nimport db.Query;\nclass Service { Adapter.Pdf render() { return null; } /* Unrelated */ }",
    [root + "svc/Adapter.java"]: "package svc;\nclass Adapter { static class Pdf {} }",
    [root + "svc/Unrelated.java"]: "package svc;\nclass Unrelated {}",
    [root + "db/Query.java"]: "package db;\nclass Query {}",
  };
  for (const [file, value] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(target, file)), { recursive: true });
    await writeFile(path.join(target, file), value);
  }
  git(target, ["init", "-q"]);
  git(target, ["add", "backend", "web"]);
  git(target, ["commit", "-qm", "fixture"]);
  const scope = await sparseSliceWorkspace(target, draft, new Set([root + "api/Handler.java"]), true);
  assert.deepEqual([...scope.selected], [root + "api/Handler.java", root + "svc/Service.java", "backend/pom.xml",
    root + "db/Query.java", root + "svc/Adapter.java"]);
  await assert.rejects(access(path.join(draft, root, "svc/Unrelated.java")));
  await assert.rejects(access(path.join(draft, "web/package.json")));
  const compile = await sparseSliceWorkspace(target, tempDir("compile-patch-draft"),
    new Set([root + "api/Handler.java"]), "compile-only");
  assert.deepEqual([...compile.selected], [root + "api/Handler.java", root + "svc/Service.java"]);
  const webEntry = "web/src/entry.ts", webHelper = "web/src/helper.ts", webLeaf = "web/src/leaf.ts";
  await mkdir(path.join(target, "web/src"));
  for (const [file, source] of [[webEntry, 'import "./helper.js";'], [webHelper, 'import "./leaf";'], [webLeaf, "export {};"]] as const)
    await writeFile(path.join(target, file), source);
  git(target, ["add", "--", webEntry, webHelper, webLeaf]);
  const webCompile = await sparseSliceWorkspace(target, tempDir("compile-web-draft"), new Set([webEntry]), "compile-only");
  assert.deepEqual([...webCompile.selected], [webEntry, webHelper]);

  const largeBuild = "<project>" + " ".repeat(63_900) + "</project>";
  await writeFile(path.join(target, "backend/pom.xml"), largeBuild);
  const tightScope = await sparseSliceWorkspace(target, tempDir("tight-patch-draft"),
    new Set([root + "api/Handler.java", root + "svc/Service.java"]), true);
  assert.deepEqual([...tightScope.selected], [root + "api/Handler.java", root + "svc/Service.java",
    root + "db/Query.java", root + "svc/Adapter.java"]);
});

test("built dependency trees include transitive Maven artifacts and npm aliases", () => {
  const maven = { groupId: "fixture", artifactId: "backend", children: [{ groupId: "org.example", artifactId: "approved", version: "1.2.3",
    children: [{ groupId: "example.legacy", artifactId: "legacy-client" }] }] };
  const npm = { name: "frontend", dependencies: { alias: { name: "@scope/real", dependencies: { transitive: {} } } } };
  assert.deepEqual(dependencyNames(maven, npm), ["@scope/real", "alias", "approved", "example.legacy", "legacy-client", "org.example", "org.example:approved:1.2.3", "transitive"]);
  assert.throws(() => dependencyNames(maven, { ...npm, problems: ["unresolved"] }), /Missing dependency trees/);
});

test("validator Maven settings mirror all repositories and reject credentials and XML injection", () => {
  assert.match(mavenMirrorSettings("http://192.0.2.1:18307/"), /<mirrorOf>\*<\/mirrorOf><url>http:\/\/192\.0\.2\.1:18307\/<\/url>/);
  assert.match(mavenMirrorSettings("http://192.0.2.1:18307/", true), /<id>central-mirror<\/id>/);
  for (const url of [undefined, "https://user:pass@example.test", "https://example.test/</url>"])
    assert.throws(() => mavenMirrorSettings(url), /invalid validator Maven mirror/i);
});

test("offline Maven failures expose an artifact coordinate but not the repository URL", () => {
  const line = "[ERROR] \tCannot access central-mirror (http://fixture.invalid/) in offline mode and the artifact org.example:client:jar:1.2.3 has not been downloaded from it before.";
  assert.equal(offlineMavenMiss(line), "org.example:client:jar:1.2.3");
  assert.equal(offlineMavenMiss(line.replace("org.example:client", "https://fixture.invalid/client")), undefined);
});

test("the offline Maven catalog distinguishes installed JARs from POMs and partial downloads", async () => {
  const root = tempDir("maven-cache");
  const dependency = path.join(root, "commons-codec/commons-codec");
  for (const [version, extensions] of [["1.0", ["pom", "jar"]], ["2.0", ["pom", "jar.lastUpdated"]], ["3.0", ["jar.lastUpdated"]]] as const) {
    const directory = path.join(dependency, version);
    await mkdir(directory, { recursive: true });
    for (const suffix of extensions) await writeFile(path.join(directory, `commons-codec-${version}.${suffix}`), "fixture");
  }
  assert.equal(await mavenCacheCatalog(root), "commons-codec:commons-codec: 1.0, 2.0 (POM only)");
  assert.deepEqual(await cachedMavenVersions(root, "..", "commons-codec"), []);
});
