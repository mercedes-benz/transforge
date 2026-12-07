// Tests onboarding.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { Client } from "pg";
import { parse } from "yaml";
import { canAct } from "../src/console/auth.ts";
import { getLegacyDecisions, legacyDecisionUpdate, saveLegacyDecisions } from "../src/console/legacy-decisions.ts";
import { createProject, matchingLaunch, onboardingCatalog, permittedBaseline, runtimeImageReady, saveProject } from "../src/console/onboarding.ts";
import { recordProjectLaunch } from "../src/console/project-receipts.ts";
import { replayConfiguration, withReplaySetting } from "../src/console/replay-setting.ts";
import { defaultDatabaseUrl } from "../src/esb/dbos.ts";
import { loadProject } from "../src/project/schema.ts";
import { tempDir } from "./helpers.ts";

test("launcher lists versioned projects, playbooks and implemented runtimes only", async () => {
  const repo = process.cwd();
  const { image } = parse(await readFile(path.join(repo, "agents/codex.yaml"), "utf8"));
  const nodes = { items: [{ status: { images: [{ names: null }, { names: [image] }] } }] };
  const catalog = await onboardingCatalog(repo, {}, image => runtimeImageReady(image, async () => JSON.stringify(nodes)));
  assert.deepEqual(catalog.agents.map(({ id, enabled }) => [id, enabled]), [["claude", false], ["codex", true], ["devin", false]]);
  assert.equal(catalog.agents.find(agent => agent.id === "claude")?.disabledReason, "credential missing");
  assert.deepEqual(catalog.models, { primary: "gpt-6.2-sol", secondary: "gpt-6-luna" });
  assert.equal(catalog.liveReplay.configured, false);
  assert.ok(catalog.liveReplay.missing.includes("TF4_VERIFY_BROWSER_IMAGE"));
  assert.ok(await matchingLaunch(repo, "openmrs", "openmrs-to-spring-boot-react"));
  assert.ok(await matchingLaunch(repo, "pop", "apple2-6502-html5"));
  assert.equal(await matchingLaunch(repo, "openmrs", "apple2-6502-html5"), undefined);
  for (const role of ["operator", "approver", "admin"] as const) assert.equal(canAct({ role }, "launch"), true);
  assert.equal(canAct({ role: "viewer" }, "launch"), false);
});

test("an external project directory adds definitions without removing bundled examples", async () => {
  const directory = tempDir("external-projects"), repo = process.cwd();
  const source = await readFile(path.join(repo, "projects/openmrs.yaml"), "utf8");
  await writeFile(path.join(directory, "external.yaml"), source);
  await symlink(path.join(directory, "external.yaml"), path.join(directory, "linked.yaml"));
  const catalog = await onboardingCatalog(repo, { TF4_PROJECTS_DIR: directory }, async () => false);
  assert.ok(catalog.projects.some(project => project.id === "openmrs"));
  assert.ok(catalog.projects.some(project => project.id === "external"));
  assert.ok(!catalog.projects.some(project => project.id === "linked"));
  assert.equal((await matchingLaunch(repo, "external", "openmrs-to-spring-boot-react", directory))?.project,
    path.join(directory, "external.yaml"));
});

test("live replay requires selection or strict parity, including recorded runs without the new setting", async () => {
  const runId = "replay-fixture";
  const candidate = { runId, candidateSha: "a".repeat(40), imageDigest: `sha256:${"b".repeat(64)}` };
  const input: Parameters<ReturnType<typeof withReplaySetting>>[1] = {
    runDir: "/runs/replay-fixture", session: "fixture", minSsim: 0.9, canMutate: () => false,
    manifest: { version: 2, runId, stateVersion: "a".repeat(64), sha256: "b".repeat(64), discoverySha256: "c".repeat(64),
      draftSha256: "d".repeat(64), at: new Date().toISOString(), by: "fixture",
      screenMappings: [], actionMappings: [], mutations: [], blocking: [] },
  };
  for (const [strictTwinParity, liveReplay, expected] of [
    [false, undefined, false], [false, true, true], [true, undefined, true], [true, false, true],
  ] as const) {
    const verify = withReplaySetting(async (received, request) => {
      assert.equal(received, candidate);
      assert.equal(request, input);
      assert.equal(expected, true);
      return { passed: true, observations: [] };
    }, async id => {
      assert.equal(id, runId);
      return [{ options: { modes: { sameLookAndFeel: true, salvageAndDomainGraph: true, strictTwinParity, liveReplay } } }];
    });
    assert.equal((await verify(candidate, input)).passed, expected);
  }
  const config = replayConfiguration({ TF4_VERIFY_BROWSER_IMAGE: "fixture/browser:mutable" });
  assert.equal(config.configured, false);
  assert.ok(config.missing.includes("TF4_VERIFY_BROWSER_IMAGE"));
});

test("launcher checks the kind runtime when the node image list is truncated", async () => {
  const image = "tf4/agent-codex:0.1.0";
  const readNodes = async () => JSON.stringify({ items: [{
    metadata: { name: "tf4-control-plane" }, status: { images: Array.from({ length: 50 }, () => ({ names: [] })) },
  }] });
  assert.equal(await runtimeImageReady(image, readNodes, async (node, tag) => {
    assert.equal(node, "tf4-control-plane");
    assert.equal(tag, "docker.io/" + image);
    return true;
  }), true);
  assert.equal(await runtimeImageReady(image, readNodes, async () => false), false);
  const digest = "docker.io/tf4/agent-codex@sha256:" + "1".repeat(64);
  assert.equal(await runtimeImageReady(digest, readNodes, async (node, ref) => {
    assert.equal(node, "tf4-control-plane");
    assert.equal(ref, digest);
    return true;
  }), true);
});

test("project creation rejects traversal, unauthorized origins and replacement", async () => {
  const repo = tempDir("onboarding");
  await mkdir(path.join(repo, "projects"));
  await mkdir(path.join(repo, "runs", "legacy-sources", "fixture"), { recursive: true });
  const env = { TF4_CONSOLE_LEGACY_HOSTS: "legacy.example.test:8080", TF4_CONSOLE_SOURCE_HOSTS: "git.example.test" };
  const input = createProject.parse({
    name: "fixture", kind: "conversion", source: "https://git.example.test/fixture",
    oldApplicationUrl: "http://legacy.example.test:8080/application",
    definition: `source:\n  commit: ${"a".repeat(40)}\nsalvage:\n  sources: { art: [input.txt] }`,
  });
  assert.equal(createProject.safeParse({ ...input, name: "../escape" }).success, false);
  assert.equal(permittedBaseline("http://legacy.example.test:8081/application", env), undefined);
  assert.equal(permittedBaseline("http://legacy.example.test:8080@elsewhere.example.test/", env), undefined);
  assert.equal(await saveProject(repo, { ...input, source: "https://elsewhere.example.test/" }, env), undefined);
  assert.equal(await saveProject(repo, { ...input, definition: "[invalid" }, env), undefined);
  await symlink(path.join(repo, "projects", "outside.yaml"), path.join(repo, "projects", "linked.yaml"));
  assert.equal(await saveProject(repo, { ...input, name: "linked" }, env), "exists");
  assert.equal(await saveProject(repo, input, env), "created");
  const file = path.join(repo, "projects", "fixture.yaml");
  assert.deepEqual(parse(await readFile(file, "utf8")).source, { repo: input.source, commit: "a".repeat(40) });
  assert.equal(await saveProject(repo, { ...input, oldApplicationUrl: "http://legacy.example.test:8080/other" }, env), "exists");
  assert.equal(parse(await readFile(file, "utf8")).oldApplicationUrl, input.oldApplicationUrl);
});

test("query-bearing legacy URLs require an exact HTTPS URL and an allowlisted host", () => {
  const baseline = "https://legacy.example.test/workflow/start.do?method=start";
  const env = { TF4_CONSOLE_LEGACY_HOSTS: "legacy.example.test", TF4_CONSOLE_LEGACY_URLS: baseline };
  assert.equal(permittedBaseline(baseline, env), baseline);
  assert.equal(permittedBaseline(baseline, { ...env, TF4_CONSOLE_LEGACY_HOSTS: "" }), undefined);
  assert.equal(permittedBaseline(baseline, { ...env, TF4_CONSOLE_LEGACY_URLS: "" }), undefined);
  assert.equal(permittedBaseline(baseline + "&redirect=https://elsewhere.example.test", env), undefined);
  assert.equal(permittedBaseline(baseline.replace("https:", "http:"), env), undefined);
});

test("conversion setup persists the exact allowlisted target and selected launch options", async () => {
  const repo = tempDir("conversion-setup");
  const playbook = "java-struts-to-spring-react";
  await Promise.all([mkdir(path.join(repo, "projects")), mkdir(path.join(repo, "playbooks"))]);
  await copyFile(`playbooks/${playbook}.yaml`, path.join(repo, "playbooks", `${playbook}.yaml`));
  const target = "https://git.example.test/work/target";
  const env = { TF4_CONSOLE_LEGACY_HOSTS: "legacy.example.test", TF4_CONSOLE_SOURCE_HOSTS: "git.example.test", TF4_CONSOLE_TARGET_REPOS: target };
  const input = createProject.parse({
    name: "workflow", kind: "conversion", source: "https://git.example.test/work/source", target,
    oldApplicationUrl: "https://legacy.example.test/start",
    definition: `source:\n  commit: ${"b".repeat(40)}\nsessionReadySelector: main\nparityReadOnlyPaths: [/start]\nsalvage:\n  sources: { business-inventory: [config.xml] }`,
    launch: { playbook, agentId: "codex", primary: "gpt-6.2-sol", secondary: "gpt-6-luna",
      modes: { sameLookAndFeel: true, salvageAndDomainGraph: true, strictTwinParity: true },
      operator: { computeProfile: "dev-local", authMode: "interactive-novnc", sessionTimeoutPattern: "SESSION_TIMEOUT",
        keepaliveMinutes: 4, embeddingModel: "text-embedding-3-large" } },
  });
  const recorded: unknown[] = [];
  assert.equal(await saveProject(repo, { ...input, target: target + "-other" }, env), undefined);
  assert.equal(await saveProject(repo, input, env, async value => { recorded.push(value); }), "created");
  const saved = await loadProject(path.join(repo, "projects", "workflow.yaml"));
  assert.deepEqual(saved.launch, input.launch);
  assert.deepEqual(saved.parityReadOnlyPaths, ["/start"]);
  assert.equal(saved.target.repo, target);
  assert.deepEqual(recorded, [saved]);
  assert.equal((await matchingLaunch(repo, input.name, playbook))?.sessionReadySelector, "main");
});

test("a recreated project YAML refreshes its stale launch receipt", async () => {
  const db = new Client({ connectionString: defaultDatabaseUrl });
  const name = `fixture-${randomUUID().slice(0, 12)}`;
  const project = { name, source: { repo: "https://git.example.test/source", commit: "a".repeat(40) },
    target: { repo: "https://git.example.test/target", branch: "main" }, salvage: { sources: {} } };
  await db.connect();
  try {
    await recordProjectLaunch(project);
    await recordProjectLaunch({ ...project, source: { ...project.source, commit: "b".repeat(40) } });
    const { rows } = await db.query<{ definition: typeof project }>("SELECT definition FROM public.tf4_project_launch WHERE project_id = $1", [name]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.definition.source.commit, "b".repeat(40));
  } finally {
    await db.query("DELETE FROM public.tf4_project_launch WHERE project_id = $1", [name]);
    await db.end();
  }
});

test("legacy operator decisions version YAML and persist to Postgres without changing project identity", async () => {
  const repo = tempDir("legacy-decisions");
  const name = `decisions-${randomUUID().slice(0, 12)}`;
  const file = path.join(repo, "projects", `${name}.yaml`);
  await mkdir(path.dirname(file));
  const db = new Client({ connectionString: defaultDatabaseUrl });
  await db.connect();
  try {
    const project = { name, source: { repo: "https://git.example.test/source", commit: "a".repeat(40) },
      target: { repo: "https://git.example.test/target", branch: "main" }, salvage: { sources: {} },
      legacyInventory: { errorCodePrefix: "ERR", errorCodeDigits: 4 } };
    await writeFile(file, "# preserve comment\n" + JSON.stringify(project, null, 2));
    const view = await getLegacyDecisions(repo, name);
    assert.ok(view);
    const run = path.join(repo, "run");
    await mkdir(path.join(run, "inventory"), { recursive: true });
    await writeFile(path.join(run, "inventory", "decision-metrics.json"), JSON.stringify({
      missingExclusions: ["fixtures/demo.txt", "config/build.xml"],
    }));
    const withCandidates = await getLegacyDecisions(repo, name, run);
    assert.deepEqual(withCandidates && "exclusionCandidates" in withCandidates && withCandidates.exclusionCandidates,
      [{ path: "fixtures/demo.txt", category: "test" }, { path: "config/build.xml", category: "config" }]);
    assert.deepEqual(withCandidates?.decisions.exclusions, []);
    const decisions = { exclusions: [{ path: "fixtures/demo.txt", reason: "Sample fixture" }],
      libraries: [{ id: "demo.Library", disposition: { mode: "replace-with", replacement: "standard.Library" }, reason: "Supported API" }],
      schedule: { path: "schedule/production.json", sha256: "b".repeat(64) }, database: { mode: "secret-ref", name: "fixture-db",
        sanitizedExport: { path: "exports/fixture.json", sha256: "a".repeat(64) } } };
    const input = legacyDecisionUpdate.parse({ version: view.version, decisions });
    assert.equal(legacyDecisionUpdate.safeParse({ ...input, decisions: { ...decisions, database: { ...decisions.database, password: "fake" } } }).success, false);
    assert.equal(legacyDecisionUpdate.safeParse({ ...input, decisions: { ...decisions, database: { ...decisions.database,
      sanitizedExport: { path: "../export.json", sha256: "a".repeat(64) } } } }).success, false);
    await assert.rejects(saveLegacyDecisions(repo, name, input, async () => { throw new Error("receipt unavailable"); }), /receipt unavailable/);
    assert.equal((await getLegacyDecisions(repo, name))?.version, view.version);
    const saved = await saveLegacyDecisions(repo, name, input);
    assert.equal(saved.status, "saved");
    const afterSave = await getLegacyDecisions(repo, name, run);
    assert.deepEqual(afterSave && "exclusionCandidates" in afterSave && afterSave.exclusionCandidates,
      [{ path: "config/build.xml", category: "config" }]);
    assert.equal((await saveLegacyDecisions(repo, name, input)).status, "conflict");
    assert.deepEqual((await loadProject(file)).legacyDecisions, decisions);
    assert.match(await readFile(file, "utf8"), /# preserve comment/);
    const { rows } = await db.query("SELECT definition FROM public.tf4_project_launch WHERE project_id = $1", [name]);
    assert.deepEqual(rows[0]?.definition.legacyDecisions, decisions);
    assert.deepEqual(rows[0]?.definition.source, project.source);
  } finally {
    const { rows } = await db.query("SELECT to_regclass('public.tf4_project_launch') AS table_name");
    if (rows[0]?.table_name) await db.query("DELETE FROM public.tf4_project_launch WHERE project_id = $1", [name]);
    await db.end();
  }
});
