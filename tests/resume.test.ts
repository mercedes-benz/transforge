// Tests resume.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BudgetedAgent } from "../src/agents/agent.ts";
import { DbosEsb, sendApproval } from "../src/esb/dbos.ts";
import { registerRunWorkflow } from "../src/engine/run.ts";
import { fakeBlocks, fakeGameAgent, fakeSource, tempDir, writeFixtureFiles } from "./helpers.ts";

test("a run interrupted at the owner gate resumes after a restart without re-running finished steps", async () => {
  const runsDir = tempDir("runs");
  const files = writeFixtureFiles(fakeSource(), path.join(tempDir("target"), "fake.git"));
  const { blocks } = fakeBlocks();
  const agent = fakeGameAgent();
  const first: string[] = [], second: string[] = [];
  const deps = (log: string[]) => ({ runsDir, blocksFor: () => blocks, onStep: (name: string) => log.push(name),
    agentFor: (_id: string, runDir: string, budgets: { perTurnRawTokens: number; perRunRawTokens: number }) => new BudgetedAgent(agent, path.join(runDir, "receipts"), budgets) });
  const runId = `resume-${Date.now()}`;
  const before = new DbosEsb();
  const workflow = registerRunWorkflow(before, deps(first));
  await before.launch();
  await before.start(workflow, runId, { runId, projectFile: files.projectFile, playbookFile: files.playbookFile });
  const statusFile = path.join(runsDir, runId, "status.json");
  for (let i = 0; i < 300 && !(existsSync(statusFile) && readFileSync(statusFile, "utf8").includes("waiting-for-assets-approval")); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(first.includes("prepare") && first.includes("salvage:assemble"));
  await before.shutdown();

  const after = new DbosEsb();
  registerRunWorkflow(after, deps(second));
  await after.launch();
  try {
    await sendApproval(runId, "assets", { by: "tester", reason: "resume", at: "now" });
    const result = await after.result<{ outcomes: { slice: string }[] }>(runId);
    assert.deepEqual(result.outcomes.map(item => item.slice), ["s1"]);
    assert.ok(!second.includes("prepare") && !second.some(name => name.startsWith("salvage:")), `replayed steps re-ran: ${second.join(", ")}`);
    assert.ok(second.some(name => name.startsWith("convert:s1:agent")));
    assert.equal(agent.turns.filter(turn => turn.label.startsWith("salvage-art")).length, 1);
  } finally { await after.shutdown(); }
});
