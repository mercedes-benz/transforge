// Tests operator decisions.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { extractLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { loadConsoleVerifier } from "../src/console/verifier-config.ts";
import { groupOperatorDecisions, operatorDecisionGroups } from "../src/console/decision-groups.ts";
import { legacyEntryPoints } from "../src/engine/legacy-entry-points.ts";
import { evaluateLegacyDecisions, inventoryDigest } from "../src/engine/legacy-plan-stage.ts";
import { operatorDecisionsTopic, operatorDecisionsWaiting, readOperatorDecisionsReview, waitForOperatorDecisions } from "../src/engine/operator-decisions.ts";
import { DbosEsb, withClient } from "../src/esb/dbos.ts";
import type { LegacyDecisions } from "../src/project/legacy-decisions.ts";
import { tempDir } from "./helpers.ts";

test("bulk proposals partition the exact missing inventory by classifier, package and JAR without deciding unknowns", async () => {
  const review = {
    metrics: { gates: { "file-assignment": "failed", "library-disposition": "failed" } as const, missingInputs: [], assumedCount: 0,
      missingExclusions: ["src/Unknown.java", "src/generated/B.java", "src/generated/A.java"], invalidExclusions: [],
      missingLibraries: ["javax.mail.Transport", "javax.mailer.Unknown", "vendor/mail-1.0.jar", "lib/mail-2.0.jar",
        "com.jcraft.jsch.Session", "lib/jsch-0.1.jar", "vendor/unknown.jar", "org.springframework.batch.core.Job",
        "vendor/spring-batch-core-5.2.4.jar"], invalidLibraries: [] },
    exclusionCandidates: [{ path: "src/generated/B.java", category: "generated" }, { path: "src/generated/A.java", category: "generated" },
      { path: "src/Unknown.java", category: "unclassified" }],
    decisions: { exclusions: [], libraries: [], database: { mode: "not-configured" as const } },
  };
  const scope = { playbookId: "java-struts-to-spring-react", project: "fixture" };
  const groups = await operatorDecisionGroups(process.cwd(), review, scope);
  assert.deepEqual(await operatorDecisionGroups(process.cwd(), { ...review, exclusionCandidates: [...review.exclusionCandidates].reverse(),
    metrics: { ...review.metrics, missingLibraries: [...review.metrics.missingLibraries].reverse(),
      missingExclusions: [...review.metrics.missingExclusions].reverse() } }, scope), groups);
  assert.deepEqual(groups.find(row => row.label === "generated · src/**")?.members, ["src/generated/A.java", "src/generated/B.java"]);
  assert.equal(groups.find(row => row.label === "unclassified · src/**")?.reason, undefined);
  assert.deepEqual(groups.find(row => row.label === "mail (JAR)")?.members, ["lib/mail-2.0.jar", "vendor/mail-1.0.jar"]);
  assert.deepEqual(groups.find(row => row.label === "javax.mail.*")?.disposition, { mode: "replace-with", replacement: "java.net.Socket" });
  assert.equal(groups.find(row => row.label === "javax.mailer.*")?.disposition, undefined);
  assert.deepEqual(groups.find(row => row.members.includes("com.jcraft.jsch.Session"))?.disposition, { mode: "replace-with", replacement: "java.nio" });
  assert.deepEqual(groups.find(row => row.label === "jsch (JAR)")?.disposition, { mode: "replace-with", replacement: "java.nio" });
  for (const id of ["org.springframework.batch.core.Job", "vendor/spring-batch-core-5.2.4.jar"])
    assert.deepEqual(groups.find(row => row.members.includes(id))?.disposition, { mode: "replace-with", replacement: "org.springframework.jdbc.core.JdbcTemplate" });
  assert.equal(groups.find(row => row.label === "unknown (JAR)")?.disposition, undefined);
  assert.deepEqual(review.decisions.libraries, []);

  const architecture = { forbiddenLibraries: ["jsch"], forbiddenJavaImports: [], requirements: [] };
  const unsafeMap = [{ match: { kind: "package", prefix: "javax.mail" }, reason: "Fixture", disposition: { mode: "replace-with", replacement: "jsch" } }];
  assert.equal(groupOperatorDecisions(review, unsafeMap, architecture).find(row => row.label === "javax.mail.*")?.disposition, undefined);
  const defaults = await operatorDecisionGroups(process.cwd(), review, scope, true);
  assert.deepEqual(defaults.find(row => row.members.includes("vendor/unknown.jar"))?.assumption,
    { mode: "assumed", rule: "unmapped-library-keep:unknown (JAR)" });
  assert.deepEqual(defaults.find(row => row.members.includes("src/Unknown.java"))?.assumption,
    { mode: "assumed", rule: "unassigned-path-exclude:unclassified · src/**" });
  assert.equal(defaults.find(row => row.members.includes("com.jcraft.jsch.Session"))?.assumption, undefined);
});

test("operator decisions checkpoint incomplete submissions and use the complete review without rewriting the inventory", async () => {
  const root = tempDir("operator-decisions");
  await mkdir(path.join(root, "source"));
  await mkdir(path.join(root, "inventory"));
  const source = { path: "Unassigned.java", text: "import java.util.List; class Unassigned {}", encoding: "utf-8" as const };
  const inventory = extractLegacyInventory([source], { errorCode: /^ERR\d{4}$/ });
  const frozen = JSON.stringify(inventory);
  const frozenFile = path.join(root, "inventory", "business_inventory.json");
  await writeFile(frozenFile, frozen);
  const sourceCommit = "a".repeat(40);
  const citation = { path: "fixture", line: 1 };
  const schema = { version: 1, sourceCommit, sql: [], unresolved: [], sha256: "b".repeat(64),
    tables: [{ name: "FIXTURE", source: citation, columns: [{ name: "ID", type: "integer", primary: true, source: citation }] }] };
  const decisions: LegacyDecisions = { exclusions: [], libraries: [], database: { mode: "not-configured" } };
  const initial = await evaluateLegacyDecisions(inventory, schema, decisions);
  const plan = { entryPoints: legacyEntryPoints(inventory, sourceCommit), inventorySha256: inventoryDigest(inventory),
    decisionReview: { ...initial, decisions }, schema, units: [] };
  const seed = JSON.stringify({ version: 1, sourceCommit, tables: [{ table: "FIXTURE", rows: [] }] });
  await writeFile(path.join(root, "seed.json"), seed);
  const sha256 = createHash("sha256").update(seed).digest("hex");
  const second: LegacyDecisions = { exclusions: [{ path: source.path, reason: "Outside fixture scope" }],
    libraries: [{ id: "java.util.List", reason: "Standard library", disposition: { mode: "keep" } }],
    schedule: { path: "schedule.json", sha256 }, database: { mode: "secret-ref", name: "fixture",
      sanitizedExport: { path: "seed.json", sha256 } } };
  const runId = `decisions-test-${randomUUID()}`;
  const esb = new DbosEsb();
  const signals: (() => void)[] = [];
  const rounds = Array.from({ length: 2 }, () => new Promise<void>(resolve => signals.push(resolve)));
  const workflow = esb.register("test.operator-decisions", async () => waitForOperatorDecisions(
    { esb, run: (name, fn) => esb.step(name, fn) }, runId, root, plan, (state, extra, checkpoint) => esb.step(checkpoint, async () => {
      assert.equal(state, operatorDecisionsWaiting);
      const { decisionRound } = extra as { decisionRound: number };
      signals[decisionRound]!();
      return state;
    }), root,
  ));
  await esb.launch();
  try {
    const handle = await esb.start(workflow, runId, null);
    const send = (round: number, decisions: LegacyDecisions) => withClient(client => client.send(runId,
      { runId, round, decisions, stateVersion: "c".repeat(64), by: "fixture-approver" }, operatorDecisionsTopic(round)));
    await Promise.race([rounds[0]!, handle.result()]);
    assert.deepEqual((await readOperatorDecisionsReview(root, 0))?.metrics.missingExclusions, [source.path]);
    await send(0, { ...second, database: { mode: "secret-ref", name: "fixture" } });
    await Promise.race([rounds[1]!, handle.result()]);
    assert.deepEqual((await readOperatorDecisionsReview(root, 1))?.metrics.missingInputs, ["sanitized-seed-export"]);
    assert.equal((await esb.status(runId))?.status, "PENDING");
    await send(1, second);
    const reviewed = await handle.result();
    assert.deepEqual(reviewed.decisions, second);
    assert.deepEqual(reviewed.gates, { "file-assignment": "passed", "library-disposition": "passed" });
    assert.equal(reviewed.expectedSeed?.[0]?.rows, 0);
    assert.equal(await readFile(frozenFile, "utf8"), frozen);
  } finally { await esb.shutdown(); }
});

test("Console verifier configuration is persisted, pinned, and restricted to the verifier cluster", async () => {
  const root = tempDir("console-verifier");
  const file = path.join(root, "console-verifier.json");
  const image = `fixture/image@sha256:${"a".repeat(64)}`;
  const config = { cluster: "kind-tf4-verify", builder: image, packager: image, browser: image, postgres: image, flyway: image,
    mavenMirror: "http://192.0.2.1:8080", seedDirectory: root };
  assert.equal(await loadConsoleVerifier(root), undefined);
  await writeFile(file, JSON.stringify(config));
  assert.deepEqual(await loadConsoleVerifier(root), config);
  for (const invalid of [{ cluster: "kind-tf4" }, { browser: "fixture/browser:latest" },
    { mavenMirror: "https://fixture.example/path?invalid=value" }]) {
    await writeFile(file, JSON.stringify({ ...config, ...invalid }));
    await assert.rejects(loadConsoleVerifier(root), /Invalid Console verifier configuration/);
  }
  await writeFile(file, "{");
  await assert.rejects(loadConsoleVerifier(root), error => error instanceof Error &&
    error.message === "Invalid Console verifier configuration." && error.cause instanceof SyntaxError);
});
