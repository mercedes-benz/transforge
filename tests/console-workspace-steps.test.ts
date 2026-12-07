// Tests console workspace steps.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import test from "node:test";

test("the console routes enterprise steps and separates crawl approval from replay mapping", async () => {
  const module = "../console/workspace-steps.mjs";
  const { currentWorkspaceStep, stepHref, stepRoute, workspaceSteps } = await import(module);
  const definitions = ["inventory", "nfr", "auth", "replay", "convert", "validate", "promote"];
  const summary = (currentStep: string, runStatus: string, status = "waiting_approval") => ({
    currentStep, runStatus,
    steps: definitions.map((id, index) => ({ id, status: id === currentStep ? status :
      index < definitions.indexOf(currentStep) ? "passed" : "pending" })),
  });
  const auth = summary("auth", "waiting_auth");
  const pages = workspaceSteps(auth);
  assert.deepEqual(pages.map(({ id, phase }: { id: string; phase: string }) => [id, phase]), [
    ["project", "done"], ["nfr", "done"], ["signin", "active"], ["crawl", "locked"], ["replay", "locked"],
    ["generate", "locked"], ["parity", "locked"], ["publish", "locked"],
  ]);
  assert.equal(currentWorkspaceStep(pages, auth).id, "signin");
  assert.deepEqual(stepRoute(stepHref("example-run", "signin")), { run: "example-run", step: "signin" });
  assert.equal(stepRoute("#/run/example-run/signin/extra"), undefined);
  assert.equal(stepRoute("#/run/%2e%2e/signin"), undefined);
  const crawl = summary("replay", "waiting_replay_allowlist");
  assert.equal(currentWorkspaceStep(workspaceSteps(crawl), crawl).id, "crawl");
  const replay = summary("replay", "waiting_replay_manifest");
  assert.equal(currentWorkspaceStep(workspaceSteps(replay), replay).id, "replay");
  assert.equal(workspaceSteps(replay)[3].phase, "done");
  const failure = summary("replay", "ERROR", "failed");
  const recorded = workspaceSteps(failure, [{ name: "legacy:lock-crawl-allowlist", finished: 1, failed: false }]);
  assert.equal(currentWorkspaceStep(recorded, failure).id, "replay");
  assert.equal(recorded[4].phase, "blocked");
  const other = { steps: [{ id: "prepare", title: "Prepare", status: "running" }], currentStep: "prepare" };
  assert.equal(currentWorkspaceStep(workspaceSteps(other), other).id, "prepare");
});
