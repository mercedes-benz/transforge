// Tests console.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse, stringify } from "yaml";
import { FakeAgent } from "../src/agents/agent.ts";
import { artifacts, containedFile, runDirectory } from "../src/console/artifacts.ts";
import { quantity } from "../src/console/metrics.ts";
import { actor } from "../src/console/server.ts";
import { catalog } from "../src/console/runtime.ts";
import { registerTwinGeneration } from "../src/engine/twin-generation.ts";
import type { Esb } from "../src/esb/index.ts";
import { fakeSource, tempDir } from "./helpers.ts";

test("console requires both the proxy token and a valid identity unless dev bypass is enabled", () => {
  const key = "FAKE-KEY-FOR-TESTING";
  const headers = { "x-tf4-user": "admin@example.test", "x-tf4-proxy-token": key };
  assert.equal(actor(headers, false, key), "admin@example.test");
  assert.equal(actor(headers, false, "wrong"), undefined);
  assert.equal(actor({ "x-tf4-user": "admin@example.test" }, false, key), undefined);
  assert.equal(actor({ ...headers, "x-tf4-user": "x /../../" }, false, key), undefined);
  assert.equal(actor({}, true, undefined), "console-dev");
});

test("console artifact access rejects traversal and symlinks; database evidence exposes totals only", async () => {
  const root = tempDir("console");
  const run = path.join(root, "demo-1");
  await mkdir(run);
  const file = path.join(run, "parity.json");
  await writeFile(path.join(run, "compiler.json"), JSON.stringify([{ id: "build", tool: "npm", passed: true }]));
  await writeFile(file, JSON.stringify({ status: "passed", rounds: [[{
    id: "db", passed: true,
    legacy: { added: 1, changed: 0, removed: 0 },
    target: { added: [{ confidential: "not for display" }], changed: [], removed: [] },
  }]] }));
  await symlink(file, path.join(run, "external.json"));
  await symlink(run, path.join(root, "alias-2"));
  for (const side of ["legacy", "target"]) {
    const turn = path.join(run, "agent", side);
    await mkdir(path.join(turn, "input"), { recursive: true });
    await mkdir(path.join(turn, "output"));
    await writeFile(path.join(turn, "input/task.json"), JSON.stringify({ label: side, budgets: { perTurnRawTokens: 1 } }));
    await writeFile(path.join(turn, "output/screen.png"), "");
  }
  await mkdir(path.join(run, "receipts"));
  await writeFile(path.join(run, "receipts/001-legacy.json"), JSON.stringify({ stoppedForBudget: true }));
  assert.equal(await runDirectory(root, "alias-2"), undefined);
  assert.equal(await containedFile(run, "../demo-1/parity.json"), undefined);
  assert.equal(await containedFile(run, "external.json"), undefined);
  const report = await artifacts(run);
  assert.deepEqual(report.builds, [{ id: "build", tool: "npm", passed: true }]);
  assert.deepEqual(report.parity?.rounds[0]?.[0]?.target, { added: 1, changed: 0, removed: 0 });
  assert.ok(!JSON.stringify(report).includes("confidential"));
  assert.equal(report.budgetStopped, true);
  assert.deepEqual(report.twins, [{
    name: "screen", reference: "agent/legacy/output/screen.png", target: "agent/target/output/screen.png",
  }]);
});

test("job telemetry converts Kubernetes quantities without inventing unsupported units", () => {
  assert.equal(quantity("673341250n", "cpu"), 673.34125);
  assert.equal(quantity("128Mi", "memory"), 128 * 1024 ** 2);
  assert.equal(quantity("3", "cpu"), 3000);
  assert.equal(quantity("10Mi", "cpu"), undefined);
  assert.equal(quantity("-1m", "cpu"), undefined);
});

test("the console catalog loads existing and twin generation profiles together", async () => {
  const config = path.join(tempDir("catalog"), "profiles.json");
  await writeFile(config, JSON.stringify([
    { id: "classic", label: "Classic", project: "projects/pop.yaml", playbook: "playbooks/apple2-6502-html5.yaml" },
    { id: "clinical", label: "Clinical", kind: "twin", project: "projects/openmrs.yaml", playbook: "playbooks/openmrs-to-spring-boot-react.yaml" },
  ]));
  assert.deepEqual((await catalog(process.cwd(), config)).map(({ kind }) => kind), ["conversion", "twin"]);
});

test("twin generation pins its source and does not promote on failed parity", async context => {
  const repo = tempDir("twin");
  const legacy = fakeSource();
  const projectFile = path.join(repo, "project.yaml"), playbookFile = path.join(repo, "playbook.yaml");
  await cp(legacy.dir, path.join(repo, "legacy"), { recursive: true });
  await writeFile(projectFile, stringify({ name: "test", source: { repo: "legacy", commit: legacy.commit },
    dependencyPins: { "example:library": "1.2.3" },
    runtimeContract: { configFile: "backend/application.yml", environment: { issuer: "TEST_ISSUER" },
      migrationDirectory: "backend/db", tables: { reference: "reference_type" },
      browserDirectory: "web/src", testIds: { start: "start-button" } },
    sourceRoot: "SRC", sourceFiles: ["SRC/PHYS.ASM"], deployment: { fixtureRequirements: ["TF4_TEST_FIXTURE"], driver: "fixture" } }));
  const playbook = parse(await readFile("playbooks/openmrs-to-spring-boot-react.yaml", "utf8"));
  playbook.endpoints.legacy = playbook.iam.issuer = "TF4_TEST_FIXTURE";
  playbook.iam.clients = { test: { clientId: "TF4_TEST_FIXTURE", secret: "TF4_TEST_FIXTURE" } };
  await writeFile(playbookFile, stringify(playbook));
  const previous = process.env.TF4_TEST_FIXTURE;
  process.env.TF4_TEST_FIXTURE = "FAKE-KEY-FOR-TESTING";
  context.after(() => {
    if (previous === undefined) delete process.env.TF4_TEST_FIXTURE;
    else process.env.TF4_TEST_FIXTURE = previous;
  });
  const esb = { register: <A, R>(_name: string, fn: (args: A) => Promise<R>) => fn,
    step: <T>(_name: string, fn: () => Promise<T>) => fn() } as Esb;
  const calls: string[] = [];
  const run = registerTwinGeneration(esb, {
    repo, runsRoot: path.join(repo, "runs"),
    agentFor: () => new FakeAgent(async turn => {
      assert.match(turn.prompt, /Pinned source inputs.*\n- \/work\/input\/source\/SRC\/PHYS.ASM/);
      assert.match(turn.prompt, /Use these exact project dependency versions wherever applicable:\n- example:library: 1\.2\.3/);
      assert.match(turn.prompt, /"issuer": "TEST_ISSUER"/);
      assert.match(await readFile(path.join(turn.inputs!.source!, "SRC/PHYS.ASM"), "utf8"), /walk 3/);
      const name = turn.label.replace("generate-", "");
      if (name === "web")
        assert.equal(await readFile(path.join(turn.inputs!.prior!, "backend", "README.md"), "utf8"), "backend");
      await mkdir(path.join(turn.cwd, name));
      await writeFile(path.join(turn.cwd, name, "README.md"), name);
      if (name === "backend") {
        await writeFile(path.join(turn.cwd, name, "application.yml"), "issuer: ${TEST_ISSUER}");
        await mkdir(path.join(turn.cwd, name, "db"));
        await writeFile(path.join(turn.cwd, name, "db", "V1.sql"), "CREATE TABLE reference_type (id int);");
      } else {
        await mkdir(path.join(turn.cwd, name, "src"));
        await writeFile(path.join(turn.cwd, name, "src", "page.html"), '<button data-testid="start-button">Start</button>');
      }
      return "candidate generated";
    }),
    drivers: new Map([["fixture", {
      compile: async () => { calls.push("compile"); return true; },
      validate: async () => { calls.push("validate"); return { fhir: true, roles: true, database: false, browser: true }; },
      promote: async () => { calls.push("promote"); },
    }]]),
  });
  const result = await run({ runId: "test-1", projectFile, playbookFile });
  assert.match(result.commit, /^[a-f0-9]{40}$/);
  assert.equal(result.promoted, false);
  assert.deepEqual(calls, ["compile", "validate"]);
  assert.deepEqual(JSON.parse(await readFile(path.join(repo, "runs", "test-1", "contract.json"), "utf8")),
    { passed: true, failures: [] });
  const replay = registerTwinGeneration(esb, {
    repo, runsRoot: path.join(repo, "runs"),
    agentFor: () => assert.fail("Replay must not generate new output."),
    compile: async candidate => {
      assert.equal(candidate.commit, result.commit);
      assert.equal(await readFile(path.join(candidate.targetRoot, "web", "README.md"), "utf8"), "web");
      assert.match(await readFile(path.join(candidate.sourceRoot, "PHYS.ASM"), "utf8"), /walk 3/);
      return true;
    },
  });
  assert.deepEqual(await replay({ runId: "test-2", projectFile, playbookFile, candidateRun: "test-1" }),
    { commit: result.commit, promoted: false });
  assert.equal(JSON.parse(await readFile(path.join(repo, "runs", "test-2", "status.json"), "utf8")).state, "blocked");
  const promote = registerTwinGeneration(esb, {
    repo, runsRoot: path.join(repo, "runs"),
    agentFor: () => assert.fail("Replay must not generate new output."),
    drivers: new Map([["fixture", {
      compile: async () => true,
      validate: async () => ({ fhir: true, roles: true, database: true, browser: true, lookAndFeel: false }),
      promote: async () => assert.fail("Visual parity failure must block promotion."),
    }]]),
  });
  assert.equal((await promote({ runId: "test-visual", projectFile, playbookFile, candidateRun: "test-1", options: {
    agentId: "codex", primary: "gpt-6.2-sol", secondary: "gpt-6-luna", oldApplicationUrl: "https://legacy.example.test",
    modes: { sameLookAndFeel: true, salvageAndDomainGraph: false, strictTwinParity: true },
  } })).promoted, false);
  assert.equal(JSON.parse(await readFile(path.join(repo, "runs", "test-visual", "status.json"), "utf8")).state, "parity-failed");
  const edited = parse(await readFile(projectFile, "utf8"));
  edited.runtimeContract.environment.issuer = "MISSING_ISSUER";
  edited.runtimeContract.tables.reference = "missing_table";
  edited.runtimeContract.testIds.start = "missing-test-id";
  await writeFile(projectFile, stringify(edited));
  calls.length = 0;
  assert.deepEqual(await run({ runId: "test-3", projectFile, playbookFile, candidateRun: "test-1" }),
    { commit: result.commit, promoted: false });
  assert.deepEqual(calls, ["compile"]);
  const rejected = JSON.parse(await readFile(path.join(repo, "runs", "test-3", "status.json"), "utf8"));
  assert.equal(rejected.state, "contract-failed");
  assert.deepEqual(rejected.failures, [
    "Missing environment binding MISSING_ISSUER in backend/application.yml.",
    "Missing CREATE TABLE missing_table in backend/db.",
    'Missing literal data-testid="missing-test-id" in web/src.',
  ]);
});
