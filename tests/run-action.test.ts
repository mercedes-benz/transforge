// Tests run action.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { enterpriseRetryStep, legacyBlockedBeforeGeneration, promotionProvenance, retryProvenance } from "../src/console/actions.ts";
import { changedPaths, git } from "../src/engine/fsutil.ts";
import { provedEnterpriseRewind, rewindJournalDigest, rewindProof, rewindProofFile } from "../src/console/rewind-proof.ts";
import { configRevision, generatedTargetFingerprint } from "../src/engine/provenance.ts";
import { runWorkflowName } from "../src/engine/run.ts";
import { twinGenerationWorkflowName } from "../src/engine/twin-generation.ts";
import { tempDir } from "./helpers.ts";

const step = (name: string, output: unknown) => ({ name, output, error: null });

test("enterprise Retry rechecks the terminal failed wave without rewinding generated slices", () => {
  const steps = [
    { ...step("enterprise:generation-budget", {}), functionID: 10 },
    { ...step("enterprise:generate:8", "a".repeat(40)), functionID: 11 },
    { ...step("enterprise:wave:8:verify:2", { failures: ["Maven dependency resolution failed."] }), functionID: 16 },
    { ...step("nfr:stop-twins", undefined), functionID: 17 },
  ];
  assert.equal(enterpriseRetryStep(runWorkflowName, "ERROR", steps), 16);
  assert.equal(enterpriseRetryStep(runWorkflowName, "ERROR", [...steps, { ...step("publish:parity-pending", {}), functionID: 18 }]), undefined);
});

test("enterprise Retry rewinds only the failed slice and preserves earlier checkpoints", () => {
  const steps = [
    { ...step("enterprise:generation-budget", {}), functionID: 10 },
    { ...step("enterprise:generate:1", "a".repeat(40)), functionID: 11 },
    { ...step("enterprise:generate:2", undefined), functionID: 12, error: new Error("budget exceeded") },
    { ...step("nfr:stop-twins", undefined), functionID: 13 },
  ];
  assert.equal(enterpriseRetryStep(runWorkflowName, "ERROR", steps), 12);
  assert.equal(enterpriseRetryStep(runWorkflowName, "PENDING", steps), undefined);
});

test("only a terminal, pre-generation enterprise block permits a version-migration Retry", () => {
  const steps = [step("inventory:deterministic-plan", {}), step("inventory:go-rules-verdict", undefined), step("status:blocked", "blocked")];
  assert.equal(legacyBlockedBeforeGeneration(runWorkflowName, "ERROR", steps), true);
  assert.equal(legacyBlockedBeforeGeneration(runWorkflowName, "PENDING", steps), false);
  assert.equal(legacyBlockedBeforeGeneration(runWorkflowName, "ERROR", steps.slice(0, 2)), false);
  assert.equal(legacyBlockedBeforeGeneration(runWorkflowName, "ERROR", [...steps, step("enterprise:generate:0:0", "a".repeat(40))]), false);
});

test("Retry rechecks the wave before dispatching a failed patch again", () => {
  const steps = [
    { ...step("enterprise:generation-budget", {}), functionID: 10 },
    { ...step("enterprise:generate:8", "a".repeat(40)), functionID: 11 },
    { ...step("enterprise:wave:8:verify:0", { failures: ["npm installation failed."] }), functionID: 12 },
    { ...step("enterprise:wave:8:patch:0", undefined), functionID: 13, error: new Error("Patch rejected") },
  ];
  assert.equal(enterpriseRetryStep(runWorkflowName, "ERROR", steps), 12);
});

test("Retry rewinds a failed focused proof patch to its wave verification", () => {
  const steps = [
    { ...step("enterprise:generation-budget", {}), functionID: 10 },
    { ...step("enterprise:wave:8:verify:0", { failures: ["proof failed"] }), functionID: 12 },
    { ...step("enterprise:wave:8:patch:0:conditional-lock", "candidate"), functionID: 13 },
    { ...step("enterprise:wave:8:patch:0:svf-pdf", undefined), functionID: 14, error: new Error("Patch rejected") },
  ];
  assert.equal(enterpriseRetryStep(runWorkflowName, "ERROR", steps), 12);
});

test("cross-version rewind requires proof for the exact journal prefix, plan, ledger, version and checkpoint", async () => {
  const root = tempDir("run-action-rewind");
  const steps = [{ ...step("enterprise:generate:8", "a".repeat(40)), functionID: 11 }];
  const binding = {
    runId: path.basename(root), fromVersion: "old", toVersion: "new", checkpoint: 12,
    checkpointName: "enterprise:wave:8:verify:0", candidate: "a".repeat(40), planSha256: "b".repeat(64), ledgerSha256: "c".repeat(64),
    journalSha256: rewindJournalDigest(steps, 12),
  };
  assert.equal(await provedEnterpriseRewind(root, binding), false);
  write(root, rewindProofFile, JSON.stringify(rewindProof(binding)));
  assert.equal(await provedEnterpriseRewind(root, binding), true);
  const journalSha256 = rewindJournalDigest([{ ...steps[0]!, output: "d".repeat(40) }], 12);
  for (const changed of [{ journalSha256 }, { checkpoint: 13 }, { toVersion: "other" },
    { candidate: "d".repeat(40) }, { planSha256: "d".repeat(64) }, { ledgerSha256: "e".repeat(64) }])
    assert.equal(await provedEnterpriseRewind(root, { ...binding, ...changed }), false);
});

function write(root: string, relative: string, text: string) {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
function checkpoint(root: string) {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "fixture"]);
  return git(root, ["rev-parse", "HEAD"]);
}

test("retry accepts only versioned tuning and the exact generated target receipt", async () => {
  const repo = tempDir("run-action-config"), target = tempDir("run-action-target");
  git(repo, ["init", "--quiet"]);
  write(repo, "prompts/convert.hbs", "original");
  const original = checkpoint(repo);
  assert.equal(configRevision(repo), original);
  git(target, ["init", "--quiet"]);
  write(target, "web/main.js", "original");
  checkpoint(target);
  write(target, "web/main.js", "generated");
  write(target, "web/new.js", "generated new file");
  const fingerprint = await generatedTargetFingerprint(target);
  const receipt = [
    step("prepare", { revision: original }),
    step("convert:page:agent:0", true),
    step("convert:page:validate:0", { ok: false, next: "stagnated", fingerprint }),
  ];
  const eligible = () => retryProvenance(repo, target, runWorkflowName, "ERROR", receipt);
  assert.equal(await eligible(), false);
  write(repo, "prompts/convert.hbs", "tuned");
  assert.equal(await eligible(), false, "dirty tuning cannot be snapshotted");
  checkpoint(repo);
  assert.equal(await eligible(), true);
  assert.equal(await retryProvenance(repo, target, runWorkflowName, "ERROR", receipt.filter(x => x.output !== true)), false);
  write(target, "web/new.js", "hand patched");
  assert.equal(await eligible(), false);
  write(target, "web/new.js", "generated new file");
  write(repo, "targets/manual.js", "hand patched");
  checkpoint(repo);
  assert.equal(await eligible(), false);
});

test("a recorded twin candidate must have a generation step and match its exact clean commit", async () => {
  const repo = tempDir("twin-config"), target = tempDir("twin-generated");
  git(repo, ["init", "--quiet"]);
  write(repo, "skills/browser.md", "original");
  const revision = checkpoint(repo);
  write(repo, "skills/browser.md", "tuned");
  checkpoint(repo);
  git(target, ["init", "--quiet"]);
  write(target, "web/main.js", "generated");
  const commit = checkpoint(target);
  const receipt = [step("twin:prepare", { revision }), step("twin:generate-web", undefined),
    step("twin:record-candidate", commit), step("twin:parity-failed", undefined)];
  assert.deepEqual(changedPaths(target), []);
  assert.equal(await promotionProvenance(target, receipt), true);
  assert.equal(await retryProvenance(repo, target, twinGenerationWorkflowName, "SUCCESS", receipt), true);
  assert.equal(await promotionProvenance(target, receipt.filter(x => x.name !== "twin:generate-web")), false);
  write(target, "web/main.js", "hand patched");
  assert.equal(await promotionProvenance(target, receipt), false);
});
