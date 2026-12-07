// Tests console summary.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { artifacts } from "../src/console/artifacts.ts";
import { consolePlaybooks } from "../src/console/metadata.ts";
import { activeJobNames, runningAgentRuns } from "../src/console/metrics.ts";
import { approveVersionedRun, runSummary, serializeSummary, stateVersion, stepProgress } from "../src/console/summary.ts";
import { tempDir } from "./helpers.ts";

const now = Date.parse("2026-01-01T00:00:00Z");
const at = new Date(now).toISOString();
const step = (name: string, id: number) => ({ id, name, failed: false, started: now - 100, finished: now });
const models = { primary: "gpt-6.2-sol", secondary: "gpt-6-luna" };
const workbook = async () => consolePlaybooks(process.cwd());

test("kind job telemetry counts only jobs with active pods", () => {
  assert.deepEqual([...activeJobNames("tf4-a-job\t1\ntf4-b-job\t\ntf4-c-job\t0\ntf4-d-job\t2\n")],
    ["tf4-a-job", "tf4-d-job"]);
});

test("kind telemetry excludes completed and failed jobs, and pending pods do not count as workers", () => {
  const jobs = activeJobNames([
    "running-job\t1\t", "pending-job\t1\t", "complete-job\t0\tComplete", "failed-job\t\tFailed",
    "terminal-job\t1\tComplete", "terminal-agent-job\t1\t",
  ].join("\n"));
  assert.deepEqual([...jobs], ["running-job", "pending-job", "terminal-agent-job"]);
  const workers = ["running", "pending", "complete", "failed", "terminal", "terminal-agent", "jobless"].map(name => ({
    metadata: { name }, spec: { runDir: "run-123/agent" }, status: name === "terminal-agent" ? { phase: "Failed" } : undefined,
  }));
  const running = new Set(["running-job", "complete-job", "failed-job", "terminal-job", "terminal-agent-job", "jobless-job"]);
  assert.deepEqual(runningAgentRuns(workers, jobs, running).map(worker => worker.metadata.name), ["running"]);
});

test("replayed twin summaries identify the generation run for token attribution", async () => {
  const id = "clinical-promotion";
  const candidateRun = "clinical-generation";
  const summary = await runSummary({ id, data: await artifacts(tempDir("console-replay")), models,
    workflow: { workflowName: "tf4.twin-generate", playbookId: undefined, state: "SUCCESS", candidateRun, budget: 4_000_000,
      started: now, finished: now, retries: 0, steps: [step("twin:restore-candidate", 0)] },
    counts: { workersActive: 0, jobsActive: 0, runWorkersActive: 0 }, sample: null, loadEvidence: async () => undefined,
  });
  assert.equal(summary.telemetry.tokens.candidateRun, candidateRun);
  assert.equal(summary.cluster, "kind-tf4");
  assert.equal(summary.egressIsolation, "unenforced");
});

test("console telemetry prefers the recorded generation plan budget over the playbook default", async () => {
  const root = tempDir("console-generation-budget");
  await mkdir(path.join(root, "receipts"));
  await writeFile(path.join(root, "receipts/generation-budget.json"), JSON.stringify({
    sliceCount: 72, estimatedRawTokens: 6_500_000, headroomPercent: 20, perRunRawTokens: 7_800_000, perTurnRawTokens: 150_000,
  }));
  const summary = await runSummary({ id: "source-only-fixture", data: await artifacts(root), models,
    workflow: { workflowName: "tf4.run", playbookId: undefined, state: "PENDING", budget: 600_000,
      started: now, finished: undefined, retries: 0, steps: [] },
    counts: { workersActive: 0, jobsActive: 0, runWorkersActive: 0 }, sample: null, loadEvidence: async () => undefined,
  });
  assert.equal(summary.telemetry.tokens.budget, 7_800_000);
});

test("turn evidence exposes sanitized per-request Codex usage and tool classifications", async () => {
  const root = tempDir("console-codex-turn");
  const output = path.join(root, "agent", "001-enterprise-generate-1", "output");
  await mkdir(output, { recursive: true });
  const request = { kind: "request", input: 100, cached: 30, output: 20, reasoning: 5 };
  await writeFile(path.join(output, "receipt.json"), JSON.stringify({ runtime: "codex",
    telemetry: [request, { kind: "tool", tool: "apply_patch", arguments: "private" }],
  }));
  assert.deepEqual((await artifacts(root)).turns[0]?.telemetry, [request, { kind: "tool", tool: "apply_patch" }]);
});

test("console summary trims a real-shaped multi-step twin run below 15 KB", async () => {
  const root = tempDir("console-summary");
  const turn = path.join(root, "agent", "001-generate-backend", "output");
  await mkdir(turn, { recursive: true });
  await mkdir(path.join(root, "receipts"));
  await writeFile(path.join(turn, "receipt.json"), JSON.stringify({ model: models.primary, runtime: "codex",
    usage: { input: 105_000, cached: 40_000, output: 5_000 } }));
  await writeFile(path.join(root, "receipts/001-generate-backend.json"), JSON.stringify({ stoppedForBudget: false, runTotalRawTokens: 110_000 }));
  await writeFile(path.join(root, "status.json"), JSON.stringify({ state: "completed", at }));
  const checks = Array.from({ length: 80 }, (_, i) => ({
    id: `fhir-resource-${i}`, passed: true, legacyStatus: 200, targetStatus: 200,
  }));
  await writeFile(path.join(root, "parity.json"), JSON.stringify({ status: "passed", rounds: [checks, [...checks,
    { id: "clinical-database", passed: true, legacy: { added: 1, removed: 0, changed: 0 },
      target: { added: [{ private: "synthetic never-rendered row" }], removed: [], changed: [] } }]] }));
  const playbookId = "openmrs-to-spring-boot-react";
  const metadata = (await workbook()).get(playbookId)!;
  const workflow = { workflowName: metadata.workflow, playbookId, state: "SUCCESS", finished: now, started: now,
    budget: 4_000_000, retries: 0, steps: Array.from({ length: 300 }, (_, index) => step(`twin:generate-backend-${index}`, index)) };
  const summary = await runSummary({ id: "clinical-123", workflow, data: await artifacts(root), metadata, models,
    counts: { workersActive: 2, jobsActive: 1, runWorkersActive: 1 }, sample: { at: new Date(now), cpu: 150, memory: 23_000_000, jobs: 1 },
    queueDepth: 3,
    loadEvidence: async () => undefined });
  const payload = serializeSummary(summary);
  assert.ok(Buffer.byteLength(payload) <= 15_000);
  assert.equal(summary.steps.length, 6);
  assert.equal(summary.currentStep, "promote");
  assert.equal(summary.runStatus, "completed");
  assert.equal(summary.telemetry.queueDepth, 3);
  assert.ok(summary.steps.every(value => value.status === "passed"));
  assert.equal(summary.parityEngines.length, 4);
  assert.equal(summary.telemetry.tokens.budget, 4_000_000);
  assert.deepEqual(summary.telemetry.tokens.byModel, { [models.primary]: 110_000 });
  assert.ok(!payload.includes("synthetic never-rendered row"));
  assert.ok(!payload.includes("twin:generate-backend-299"));

  const longestText = "\u0001";
  const longSummary = {
    ...summary,
    steps: Array.from({ length: 8 }, (_, index) => ({
      ...summary.steps[0]!, id: `step-${index}-${"a".repeat(57)}`, title: longestText.repeat(100),
    })),
    parityEngines: Array.from({ length: 6 }, (_, index) => ({
      id: `engine-${index}-${"a".repeat(55)}`, result: "5/5 passed", sourceRun: "clinical-123",
      step: `step-${index}-${"a".repeat(57)}`, title: longestText.repeat(100), reference: longestText.repeat(220),
      notes: Array.from({ length: 12 }, () => longestText.repeat(120)),
    })),
    previews: Array.from({ length: 4 }, () => ({ title: longestText.repeat(100), url: "http://localhost/" })),
  };
  assert.ok(Buffer.byteLength(JSON.stringify(longSummary)) > 15_000);
  assert.ok(Buffer.byteLength(serializeSummary(longSummary)) <= 15_000);
});

test("versioned approval rejects stale and missing clicks with 409 without sending an event", async () => {
  const metadata = (await workbook()).get("apple2-6502-html5")!;
  assert.ok(metadata.steps.find(step => step.id === "convert")?.panels.includes("slices"));
  const id = "conversion-123";
  const waiting = { state: "waiting-for-assets-approval", at };
  const workflow = { workflowName: metadata.workflow, playbookId: "apple2-6502-html5", state: "PENDING", started: now,
    finished: undefined, budget: 20_000_000, retries: 0, steps: [step("prepare", 0), step("salvage:assemble", 1)] };
  const sent: string[] = [];
  const send = async (version: string) => { sent.push(version); };
  const before = stateVersion(id, workflow, waiting);
  const changed = { ...workflow, steps: [...workflow.steps, step("DBOS.recv", 2)] };
  assert.deepEqual(stepProgress(metadata.steps, workflow, waiting).steps.map(value => value.status),
    ["passed", "passed", "waiting_approval", "pending", "pending"]);
  assert.equal(stateVersion(id, workflow, { ...waiting }), before);
  assert.equal((await approveVersionedRun(id, before, changed, waiting, send)).status, 409);
  assert.equal((await approveVersionedRun(id, undefined, workflow, waiting, send)).status, 409);
  assert.equal((await approveVersionedRun(id, before, workflow, { ...waiting, state: "converting" }, send)).status, 409);
  assert.deepEqual(sent, []);
  assert.equal((await approveVersionedRun(id, before, workflow, waiting, send)).status, 202);
  assert.deepEqual(sent, [before]);
});

test("conversion roadmap shows NFR and sign-in operator waits ahead of replay", async () => {
  const metadata = (await workbook()).get("java-struts-to-spring-react")!;
  const workflow = { workflowName: metadata.workflow, playbookId: "java-struts-to-spring-react",
    state: "PENDING", started: now, finished: undefined, budget: undefined, retries: 0,
    steps: [step("inventory:deterministic-plan", 1), step("nfr:snapshot", 2)] };
  const nfr = stepProgress(metadata.steps, workflow, { state: "waiting_nfr_contract", at });
  assert.equal(nfr.currentStep, "nfr");
  assert.deepEqual(nfr.steps.slice(0, 4).map(item => item.status), ["passed", "waiting_approval", "pending", "pending"]);
  const auth = stepProgress(metadata.steps, workflow, { state: "waiting_auth", at });
  assert.equal(auth.currentStep, "auth");
  assert.deepEqual(auth.steps.slice(0, 4).map(item => item.status), ["passed", "passed", "waiting_approval", "pending"]);
});
