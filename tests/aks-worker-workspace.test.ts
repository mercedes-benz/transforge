// Exercises workspace tar transport through the normal AgentRun worker runner.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { CrossplaneRunner } from "../src/agents/crossplane.ts";
import { tempDir } from "./helpers.ts";

test("an ephemeral AgentRun executes a staged POSIX file and syncs edits and deletions", async context => {
  const original = process.env;
  process.env = { ...original, TF4_AGENT_NAMESPACE: "transforge4", TF4_AGENT_WORKSPACE: "ephemeral" };
  context.after(() => { process.env = original; });
  const runsRoot = tempDir("aks-worker"), runDir = path.join(runsRoot, "workspace-fixture");
  const workspace = tempDir("aks-worker-posix");
  const turn = path.join(runDir, "agent/001-fake");
  writeFileSync(path.join(workspace, "probe.sh"), "#!/bin/sh\nprintf fixture", { mode: 0o750 });
  writeFileSync(path.join(workspace, "removed.txt"), "remove");
  mkdirSync(path.join(workspace, ".git"));
  writeFileSync(path.join(workspace, ".git", "sentinel"), "keep");
  const runner = new CrossplaneRunner({ runsRoot, runDir, runtime: "fake", images: { fake: "example.invalid/fake" } }, async (args, input) => {
    if (args[0] === "apply") {
      assert.deepEqual(JSON.parse(input!).spec.crossplane, { compositionRef: { name: "agentrun-aks-workspace" } });
      assert.equal(JSON.parse(input!).metadata.namespace, "transforge4");
      const volume = tempDir("aks-pod-emptydir");
      execFileSync("tar", ["-xf", path.join(turn, "workspace.tar"), "-C", volume]);
      assert.equal(execFileSync(path.join(volume, "probe.sh"), { encoding: "utf8" }), "fixture");
      assert.equal(existsSync(path.join(volume, ".git")), false);
      rmSync(path.join(volume, "removed.txt"));
      writeFileSync(path.join(volume, "added.txt"), "output");
      execFileSync("tar", ["-cf", path.join(turn, "workspace.result.tar"), "-C", volume, "."]);
      writeFileSync(path.join(turn, "output/result.json"), '{"status":"completed","summary":"fixture"}');
      writeFileSync(path.join(turn, "output/receipt.json"), '{"usage":{"input":1,"cached":0,"output":1}}');
    }
    return args[0] === "get" ? '{"status":{"phase":"Succeeded"}}' : "";
  });
  await runner.execute({ label: "fake", runtime: "fake", task: {}, prompt: "", budget: 20, workspace });
  assert.equal(readFileSync(path.join(workspace, "added.txt"), "utf8"), "output");
  assert.equal(readFileSync(path.join(workspace, ".git", "sentinel"), "utf8"), "keep");
  assert.equal(existsSync(path.join(workspace, "removed.txt")), false);
});
