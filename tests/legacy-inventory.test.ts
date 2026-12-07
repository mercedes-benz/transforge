// Tests legacy inventory.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { extractLegacyInventory, readLegacyInventory } from "../modules/legacy-inventory/index.ts";
import { planLegacyInventory, type LegacyTrack } from "../src/engine/legacy-plan.ts";
import { legacyDecisionMetrics } from "../src/engine/legacy-decision-metrics.ts";

test("legacy inventory derives deterministic denominators and joins Struts, JSP, Torque and Java evidence", () => {
  const sources = Object.entries({
    "config/aaa-validation.xml": '<form-validation><form name="lookup"><field property="name" depends="required"/></form></form-validation>',
    "config/struts-config.xml": `<!DOCTYPE struts-config SYSTEM "https://example.invalid/struts.dtd">
<!-- <action path="/ignore"/> -->
<struts-config>
<form-beans><form-bean name="lookup" type="app.LookupForm"/></form-beans>
<action-mappings><action path="/lookup" type="app.LookupAction" name="lookup"><forward path="lookup.page"/></action>
<action path="/missing" type="app.MissingAction" forward="missing.page"/></action-mappings></struts-config>`,
    "config/tiles.xml": '<tiles-definitions><definition name="lookup.page"><put name="content" value="/WEB-INF/jsp/lookup.jsp"/></definition></tiles-definitions>',
    "web/WEB-INF/jsp/lookup.jsp": '<bean:message key="ERR0001"/>',
    "src/LookupAction.java": "package app; class LookupAction { void run() { new LookupCmd(); } }",
    "src/LookupCmd.java": 'package app; class LookupCmd { void run() { CustomerPeer.find(); fail("ERR0001"); } }',
    "src/BaseCustomerPeer.java": 'class BaseCustomerPeer { static final String TABLE_NAME = "CUSTOMER"; }',
    "src/A.java": "import java.util.List;\nimport static app.Utility.value;\nclass A {}",
    "schema.xml": '<database><table name="customer"/></database>',
    "labels.props": "ERR0001=Required\nERR0002=Invalid",
    "job/Sync.java": "package app.batch.sync; class Sync { public static void main(String[] args) {} }",
    "job/Cleanup.java": "package app; class Cleanup implements org.quartz.Job {}",
    "schedule.cron": "# nightly\n0 2 * * * /path/command",
    "exchange/import.cmd": "import fixture",
  }).map(([path, text]) => ({ path, text, encoding: "utf-8" as const }));
  const options = { errorCode: /^ERR\d{4}$/, fileExchangePaths: /^exchange\// };
  const result = extractLegacyInventory(sources, options);
  assert.deepEqual(extractLegacyInventory([...sources].reverse(), options), result);
  assert.deepEqual(result.counts, { action: 2, screen: 1, form: 1, validation: 1, table: 1, error: 2, batch: 1, scheduler: 2, "file-exchange": 1 });
  const entry = result.nodes.find(node => node.name.endsWith("#/lookup"));
  assert.deepEqual(entry?.citations, [
    { path: "config/struts-config.xml", line: 5 },
    { path: "src/LookupAction.java", line: 1 },
    { path: "src/LookupCmd.java", line: 1 },
  ]);
  assert.deepEqual(result.libraries.imports, [
    { name: "app.Utility.value", files: ["src/A.java"], occurrences: 1 },
    { name: "java.util.List", files: ["src/A.java"], occurrences: 1 },
  ]);
  assert.deepEqual(result.files.find(file => file.path === "src/A.java"), { path: "src/A.java", assigned: false, read: true });
  assert.deepEqual(result.links.filter(link => link.from === entry?.id).map(link => link.label).sort(),
    ["references-error", "renders", "uses-form", "uses-table"]);
  assert.ok(result.links.some(link => link.label === "validates"));
  assert.deepEqual(result.errorClasses.map(item => [item.defined, item.referencedInCode]), [[true, true], [true, false]]);
  assert.deepEqual(result.screenClasses.map(item => item.classification), ["forward-target"]);
  assert.deepEqual(result.unresolved.map(edge => edge.label).sort(), ["implemented-by", "renders"]);
  const tracks: LegacyTrack[] = [
    { id: "frontend", archetype: "ui", dependsOn: ["backend"] },
    { id: "backend", archetype: "api", dependsOn: ["database"] },
    { id: "database", archetype: "data-migration", dependsOn: [] },
    { id: "batch", archetype: "batch", dependsOn: ["database"] },
    { id: "schedule", archetype: "scheduler", dependsOn: ["batch"] },
    { id: "exchange", archetype: "file-exchange", dependsOn: ["batch"] },
  ];
  const plan = planLegacyInventory(result, tracks);
  const unitPosition = (kind: string) => plan.units.findIndex(unit => unit.kind === kind);
  assert.ok(unitPosition("table") < unitPosition("action"));
  assert.ok(unitPosition("action") < unitPosition("screen"));
  assert.ok(unitPosition("batch") < unitPosition("scheduler"));
  assert.deepEqual(plan.coverage.action, { planned: 2, total: 2 });
  assert.equal(plan.units.length, result.nodes.length);
  assert.throws(() => planLegacyInventory(result, tracks.filter(track => track.id !== "exchange")), /Missing track/);
  assert.throws(() => planLegacyInventory(result, tracks.map(track =>
    track.id === "database" ? { ...track, dependsOn: ["frontend"] } : track)), /Cyclic/);
});

test("legacy inventory reads tracked files and detects non-UTF-8 Shift-JIS file exchange", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tf4-inventory-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    await mkdir(path.join(root, "exchange"));
    await writeFile(path.join(root, "exchange", "sample.cmd"), Buffer.from([0x82, 0xa0]));
    await writeFile(path.join(root, "fixture.jar"), "");
    await writeFile(path.join(root, "untracked.jsp"), "not inventoried");
    await symlink("untracked.jsp", path.join(root, "linked.jsp"));
    execFileSync("git", ["-C", root, "add", "exchange/sample.cmd", "linked.jsp", "fixture.jar"]);
    const result = await readLegacyInventory(root, { errorCode: /^ERR\d{4}$/, fileExchangePaths: /^exchange\// });
    assert.deepEqual(result.encodings, [{ path: "exchange/sample.cmd", encoding: "shift_jis" }]);
    assert.equal(result.counts.screen, 0);
    assert.deepEqual(result.libraries.jars, ["fixture.jar"]);
    assert.equal(result.files.find(file => file.path === "fixture.jar")?.unreadReason, "binary");
    assert.deepEqual(result.files.map(file => file.path), ["exchange/sample.cmd", "fixture.jar", "linked.jsp"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("declared bundles and form/peer implementations get work-unit citations; classifications alone never exclude files", () => {
  const input = {
    "conf/struts-config.xml": '<struts-config><form-bean name="search" type="app.SearchForm"/><message-resources parameter="app.Labels"/></struts-config>',
    "src/app/SearchForm.java": "package app; class SearchForm {}",
    "src/app/Labels_ja_JP.props": "help=Help",
    "src/other/Labels_ja_JP.props": "help=Different",
    "src/app/BaseCustomerPeer.java": 'class BaseCustomerPeer { static final String TABLE_NAME = "CUSTOMER"; }',
    "src/app/BaseCustomer.java": "/** This class was autogenerated by Torque on: */ class BaseCustomer {}",
    "src/app/OrphanPeer.java": "/** This class was autogenerated by Torque on: */ class OrphanPeer {}",
    "src/test/app/Unlinked.java": "package app; class Unlinked {}",
  };
  const sources = Object.entries(input).map(([path, text]) => ({ path, text, encoding: "utf-8" as const }));
  const inventory = extractLegacyInventory(sources, { errorCode: /^ERR\d+$/ }, [...Object.keys(input), "vendor/dependency.jar"]);
  assert.deepEqual(inventory.nodes.find(node => node.kind === "form")?.citations.map(c => c.path),
    ["conf/struts-config.xml", "src/app/SearchForm.java", "src/app/Labels_ja_JP.props"]);
  assert.ok(inventory.nodes.find(node => node.kind === "table")?.citations.some(c => c.path === "src/app/BaseCustomer.java"));
  assert.deepEqual(inventory.files.filter(file => !file.assigned).map(file => [file.path, file.category]),
    [["src/app/OrphanPeer.java", "generated-torque"], ["src/other/Labels_ja_JP.props", "resource"],
      ["src/test/app/Unlinked.java", "test"], ["vendor/dependency.jar", "vendor"]]);
  assert.deepEqual(legacyDecisionMetrics(inventory).missingExclusions, inventory.files.filter(file => !file.assigned).map(file => file.path));
});

test("decisions account for exact unassigned paths and inventoried libraries, without treating missing inputs as configured", () => {
  const inventory = extractLegacyInventory([
    { path: "Entry.java", text: "import example.Service;\nclass Entry {}", encoding: "utf-8" },
  ], { errorCode: /^ERR\d{4}$/ }, ["Entry.java", "vendor/fixture.jar"]);
  assert.deepEqual(legacyDecisionMetrics(inventory).missingInputs, ["production-schedule", "database-access"]);
  const decisions = {
    exclusions: inventory.files.map(file => ({ path: file.path, reason: "Fixture material" })),
    libraries: ["example.Service", "vendor/fixture.jar"].map(id => ({ id, disposition: { mode: "keep" as const }, reason: "Fixture" })),
    database: { mode: "not-configured" as const },
  };
  const accounted = legacyDecisionMetrics(inventory, decisions);
  assert.deepEqual(accounted.gates, { "file-assignment": "passed", "library-disposition": "passed" });
  assert.deepEqual(legacyDecisionMetrics(inventory, { ...decisions,
    database: { mode: "secret-ref", name: "fixture" } }).missingInputs, ["production-schedule", "sanitized-seed-export"]);
  const stale = legacyDecisionMetrics(inventory, { ...decisions, exclusions: [], libraries: [] });
  assert.deepEqual(stale.gates, { "file-assignment": "failed", "library-disposition": "failed" });
  assert.deepEqual(stale.missingLibraries, ["example.Service", "vendor/fixture.jar"]);
});
