// Tests console run feedback.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { artifacts } from "../src/console/artifacts.ts";
import { legacyStatus } from "../src/console/legacy-session.ts";
import { writeJson } from "../src/engine/fsutil.ts";

test("Console progress uses only recorded crawl counts and completed generation receipts", async context => {
  const root = await mkdtemp(path.join(tmpdir(), "tf4-progress-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const at = "2026-12-07T00:00:00.000Z";
  const crawl = { discovered: 3, visited: 2, frontier: 1, blockedMutations: 4, at };
  await writeJson(path.join(root, "agent/009-legacy-session/output/crawl-progress.json"), crawl);
  const ledger = path.join(root, "inventory/generation-slices");
  await writeJson(path.join(ledger, "progress-plan.json"), { slices: 16, waves: 2 });
  await writeJson(path.join(ledger, "1.json"), { status: "generated" });
  await writeJson(path.join(ledger, "2.json"), { status: "failed" });
  await writeJson(path.join(ledger, "waves/8-0.json"), { throughSlice: 8, failures: [] });
  await writeJson(path.join(ledger, "waves/8-1.json"), { throughSlice: 8, failures: [] });
  await writeJson(path.join(ledger, "waves/16-0.json"), { throughSlice: 16, failures: ["failed"] });
  const data = await artifacts(root);
  assert.ok("progress" in data && data.progress);
  assert.deepEqual(data.progress.crawl, crawl);
  const { generation } = data.progress;
  assert.ok(generation?.at);
  assert.deepEqual({ ...generation, at: undefined }, { slices: 1, slicesTotal: 16, waves: 1, wavesTotal: 2, at: undefined });
});

test("Console notices route to the pending gate, dismiss without reappearing on polling, and retain history", async () => {
  const module = "../console/run-feedback.mjs";
  const { noticeHistory, runNotice, progressDetails } = await import(module);
  const vncModule = "../console/vnc.mjs";
  const { signInVerified, updateSignInVerdict } = await import(vncModule);
  const history = noticeHistory();
  const gate = runNotice({ runStatus: "waiting_replay_allowlist" });
  history.record("run-a", gate);
  assert.equal(history.active("run-a").step, "crawl");
  history.dismiss(history.active("run-a").id);
  history.record("run-a", gate);
  assert.equal(history.active("run-a"), undefined);
  history.record("run-a", undefined);
  history.record("run-a", gate);
  assert.equal(history.entries().length, 2);
  history.record("run-a", runNotice({ runStatus: "waiting_auth", legacySignIn: { probe: { reason: "page-timeout" } } }));
  assert.equal(history.active("run-a").step, "signin");
  assert.equal(history.active("run-a").event, "timeout");
  const resuming = legacyStatus({ state: "waiting_auth" }, { state: "active", at: "2026-12-07T00:01:00Z", stateFile: "state.json" });
  assert.equal(resuming?.state, "resuming_legacy");
  assert.equal(runNotice({ runStatus: resuming?.state }).title, "Resume accepted. Waiting for the workflow to continue.");
  const verdict = { textContent: "" };
  updateSignInVerdict(verdict, { probe: { reason: "passed" } }, signInVerified({ runStatus: resuming?.state, availableActions: [] }));
  assert.match(verdict.textContent, /^Signed in /);
  assert.equal(progressDetails({}, "generate").total, undefined);
  assert.equal(progressDetails({ parity: { passed: 1, total: 3 } }, "parity").text, "1/3 checks passed");
});
