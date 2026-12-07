// Tests engine.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BudgetedAgent } from "../src/agents/agent.ts";
import { checkModuleLines } from "../src/checks/module-lines.ts";
import { startConsole } from "../src/console/server.ts";
import { DbosEsb, sendApproval, withClient } from "../src/esb/dbos.ts";
import { runQueue } from "../src/esb/run-queue.ts";
import { registerRunWorkflow } from "../src/engine/run.ts";
import { changedPaths, git } from "../src/engine/fsutil.ts";
import { fakeBlocks, fakeGameAgent, fakeSource, tempDir, writeFixtureFiles } from "./helpers.ts";

async function waitFor(condition: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`timed out waiting for ${what}`);
}

test("write-scope inventory preserves unstaged paths, including whitespace", () => {
  const repo = tempDir("scopes");
  const file = "tracked file ";
  git(repo, ["init", "--quiet"]);
  writeFileSync(path.join(repo, file), "before");
  git(repo, ["add", "--", file]);
  git(repo, ["commit", "-m", "seed"]);
  writeFileSync(path.join(repo, file), "after");
  writeFileSync(path.join(repo, "untracked file"), "new");
  assert.deepEqual(changedPaths(repo), [file, "untracked file"]);
});

test("module line limit includes inherited code and new modules, not ignored builds or other scopes", async () => {
  const repo = tempDir("module-lines");
  git(repo, ["init", "--quiet"]);
  mkdirSync(path.join(repo, "web", "dist"), { recursive: true });
  writeFileSync(path.join(repo, ".gitignore"), "web/dist/\n");
  writeFileSync(path.join(repo, "web", "inherited.mjs"), "// line\r\n".repeat(300));
  git(repo, ["add", "--", ".gitignore", "web/inherited.mjs"]);
  git(repo, ["commit", "-m", "seed"]);
  writeFileSync(path.join(repo, "web", "new.ts"), "// line\n".repeat(300));
  writeFileSync(path.join(repo, "web", "boundary.js"), "// line\n".repeat(299));
  writeFileSync(path.join(repo, "web", "dist", "built.js"), "// line\n".repeat(300));
  writeFileSync(path.join(repo, "other.js"), "// line\n".repeat(300));
  assert.deepEqual(await checkModuleLines(repo, ["web/**"], 299), [
    "web/inherited.mjs has 300 lines (maximum 299); split it by subsystem.",
    "web/new.ts has 300 lines (maximum 299); split it by subsystem.",
  ]);
});

test("salvage → gate → convert → validate runs end to end, retrying a bad citation and a failed validation", async () => {
  const esb = new DbosEsb();
  const runsDir = tempDir("runs");
  const { blocks } = fakeBlocks();
  const agent = fakeGameAgent();
  const source = fakeSource();
  const targetRepo = path.join(tempDir("target"), "fake.git");
  const files = writeFixtureFiles(source, targetRepo);
  const workflow = registerRunWorkflow(esb, { runsDir, blocksFor: () => blocks, agentFor: (_id, runDir, budgets) => new BudgetedAgent(agent, path.join(runDir, "receipts"), budgets) });
  await esb.launch();
  const runId = `e2e-${Date.now()}`;
  try {
    const handle = await esb.start(workflow, runId, { runId, projectFile: files.projectFile, playbookFile: files.playbookFile });
    const statusFile = path.join(runsDir, runId, "status.json");
    await waitFor(() => existsSync(statusFile) && readFileSync(statusFile, "utf8").includes("waiting-for-assets-approval"), "the assets gate");
    assert.ok(existsSync(path.join(runsDir, runId, "contact-sheet.html")));
    assert.match(readFileSync(path.join(runsDir, runId, "contact-sheet.html"), "utf8"), /salvaged\/art\/f1\.png/);
    await sendApproval(runId, "assets", { by: "tester", reason: "looks right", at: new Date().toISOString() });
    const result = await handle.result() as { outcomes: { slice: string; iterations: number; commit: string }[] };
    assert.deepEqual(result.outcomes.map(item => [item.slice, item.iterations]), [["s1", 2]]);
    assert.deepEqual(agent.turns.map(turn => turn.label), ["salvage-art-0", "salvage-gameplay-0", "salvage-gameplay-1", "convert-s1-0", "convert-s1-1"]);
    assert.match(agent.turns[2]!.prompt, /beyond its \d+ lines/);
    assert.match(agent.turns[3]!.prompt, /art \(images\): 1 entries/);
    assert.match(agent.turns[4]!.prompt, /Scenario walk step 1: #s\[data-x\]/);
    assert.equal(git(targetRepo, ["rev-parse", `tf4/${runId}/s1`]).length, 40);
    assert.ok(readdirSync(path.join(runsDir, runId, "receipts")).length === 5);
    assert.ok(readdirSync(path.join(runsDir, runId, "validation")).some(name => name === "walk.png"));
  } finally { await esb.shutdown(); }
});

test("original-recreation rejects shipping salvaged media and the slice fails after the iteration limit", async () => {
  const esb = new DbosEsb();
  const runsDir = tempDir("runs");
  const { blocks } = fakeBlocks();
  const agent = fakeGameAgent({ shipMedia: true });
  const files = writeFixtureFiles(fakeSource(), path.join(tempDir("target"), "fake.git"));
  const workflow = registerRunWorkflow(esb, { runsDir, blocksFor: () => blocks, agentFor: (_id, runDir, budgets) => new BudgetedAgent(agent, path.join(runDir, "receipts"), budgets) });
  await esb.launch();
  const runId = `policy-${Date.now()}`;
  try {
    const handle = await esb.start(workflow, runId, { runId, projectFile: files.projectFile, playbookFile: files.playbookFile });
    await waitFor(() => existsSync(path.join(runsDir, runId, "status.json")) && readFileSync(path.join(runsDir, runId, "status.json"), "utf8").includes("waiting"), "the gate");
    await sendApproval(runId, "assets", { by: "tester", reason: "ok", at: "now" });
    await assert.rejects(handle.result(), /original-recreation forbids shipping salvaged media/);
  } finally { await esb.shutdown(); }
});

test("a real DBOS fork stores its lineage and writes to a fresh run directory", async () => {
  const esb = new DbosEsb();
  const runsDir = tempDir("fork-runs");
  const { blocks } = fakeBlocks();
  const agent = fakeGameAgent();
  const files = writeFixtureFiles(fakeSource(), path.join(tempDir("fork-target"), "fake.git"));
  const workflow = registerRunWorkflow(esb, { runsDir, blocksFor: () => blocks, agentFor: (_id, dir, budgets) =>
    new BudgetedAgent(agent, path.join(dir, "receipts"), budgets) });
  const parent = `fork-parent-${Date.now()}`, child = `${parent}-retry`;
  await esb.launch();
  try {
    await esb.registerQueue(runQueue);
    const handle = await esb.start(workflow, parent, { runId: parent, ...files, only: ["art"] });
    await handle.result();
    const statusPath = path.join(runsDir, parent, "status.json");
    const original = readFileSync(statusPath, "utf8");
    await withClient(async client => {
      assert.equal(await client.forkWorkflow(parent, 0, {
        newWorkflowID: child, applicationVersion: esb.applicationVersion(), queueName: runQueue,
      }), child);
    });
    await esb.result(child);
    const [row] = await withClient(client => client.listWorkflows({ workflowIDs: [child] }));
    assert.equal(row?.forkedFrom, parent);
    assert.equal(JSON.parse(readFileSync(path.join(runsDir, child, "status.json"), "utf8")).runId, child);
    assert.equal(readFileSync(statusPath, "utf8"), original);
    const console = await startConsole({ AUTH_DEV_BYPASS: "true", TF4_RUNS_DIR: runsDir }, 0);
    try {
      if (!console.listening) await once(console, "listening");
      const address = console.address();
      assert.ok(address && typeof address === "object");
      const root = `http://127.0.0.1:${address.port}/api/runs/${parent}`;
      const summary = await fetch(`${root}/summary`);
      assert.equal(summary.status, 200);
      assert.deepEqual((await summary.json() as { availableActions: string[] }).availableActions, []);
      for (const action of ["retry", "promote", "resume"]) {
        const response = await fetch(`${root}/${action}`, {
          method: "POST", headers: { "X-TF4-Console": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ stateVersion: "stale" }),
        });
        assert.equal(response.status, 409);
      }
    } finally { await new Promise<void>(resolve => console.close(() => resolve())); }
  } finally { await esb.shutdown(); }
});
