// Exercises the deferred parity and promotion checkpoints without a live run.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { assertDeferredCandidate, deferredParityWaiting, deferredPromotionWaiting,
  waitForDeferredApproval, waitForDeferredParity } from "../src/engine/deferred-parity.ts";
import { git } from "../src/engine/fsutil.ts";
import { tempDir } from "./helpers.ts";

test("deferred parity pauses on a verified commit and rejects a change before continuing", async () => {
  const run = tempDir("deferred-parity");
  const target = path.join(run, "target");
  await mkdir(target);
  git(target, ["init"]);
  git(target, ["commit", "--allow-empty", "-m", "candidate"]);
  const sha = git(target, ["rev-parse", "HEAD"]);
  const states: string[] = [];
  const status = async (state: string) => { states.push(state); };
  const stage = { run: async <T>(_name: string, fn: () => Promise<T>) => fn(), esb: {
    async receive<T>(topic: string): Promise<T | null> {
      assert.equal(states.at(-1), topic);
      assert.deepEqual(JSON.parse(await readFile(path.join(run, "receipts/deferred-parity.json"), "utf8")),
        { candidateSha: sha, parity: "deferred" });
      return null;
    },
  } };
  await assert.rejects(waitForDeferredParity(stage, run, sha, status), /requires operator approval/);
  await assert.rejects(waitForDeferredApproval(stage, status, deferredPromotionWaiting), /requires operator approval/);
  assert.deepEqual(states, [deferredParityWaiting, deferredPromotionWaiting]);
  assert.doesNotThrow(() => assertDeferredCandidate(run, sha));
  await writeFile(path.join(target, "unverified.java"), "fixture");
  assert.throws(() => assertDeferredCandidate(run, sha), /exact clean frozen candidate/);
});
