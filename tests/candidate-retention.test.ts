// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { git } from "../src/engine/fsutil.ts";
import { retainCandidate } from "../src/engine/publish-target.ts";
import { tempDir } from "./helpers.ts";

test("frozen candidates bind a private run/step ref and record it only after publisher verification", async context => {
  const runDir = path.join(tempDir("candidate-retention"), "fixture-run");
  const target = path.join(runDir, "target");
  await mkdir(target, { recursive: true });
  git(target, ["init"]);
  git(target, ["commit", "--allow-empty", "-m", "candidate"]);
  const sha = git(target, ["rev-parse", "HEAD"]);
  const repository = "https://git.example.test/fixture/target";
  const image = "registry.azurecr.io/transforge4/runtime@sha256:" + "a".repeat(64);
  for (const [key, value] of Object.entries({
    TF4_CONSOLE_TARGET_REPOS: repository, TF4_AGENT_WORKSPACE: "ephemeral", TF4_AGENT_NAMESPACE: "tf4-fixture",
    TF4_CANDIDATE_PUBLISH_IMAGE: image, TF4_CANDIDATE_PUBLISH_PVC: "fixture-runs",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    context.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const step = "wave-8-verify-0";
  const ref = `refs/heads/tf4/fixture-run-candidates/${step}`;
  const receipt = (id: string) => path.join(runDir, "inventory", "candidate-checkpoints", `${id}.json`);
  const commands: string[] = [];
  const apply = async (args: string[], input?: string) => {
    commands.push(args[0]!);
    await assert.rejects(readFile(receipt(step)), { code: "ENOENT" });
    if (input) {
      const job = JSON.parse(input);
      assert.equal(job.metadata.namespace, "tf4-fixture");
      const pod = job.spec.template.spec;
      assert.equal(pod.automountServiceAccountToken, false);
      assert.deepEqual(pod.volumes.find((item: { name: string }) => item.name === "credentials").secret, { secretName: "tf4-git" });
      assert.deepEqual(pod.volumes.find((item: { name: string }) => item.name === "bundle").persistentVolumeClaim,
        { claimName: "fixture-runs", readOnly: true });
      const container = pod.containers[0];
      assert.equal(container.image, image);
      assert.deepEqual(container.command.slice(-4), [repository, ref.slice("refs/heads/".length), "checkpoint", sha]);
      assert.match(container.command[2], /if \(remote\(\) !== expected\) throw new Error/);
      const subPath = container.volumeMounts[0].subPath as string;
      assert.match(subPath, /^fixture-run\/publish\/checkpoint-[a-f0-9-]+$/);
      assert.equal(git(target, ["bundle", "list-heads", path.join(runDir, "..", subPath, "build.bundle")]), `${sha} HEAD`);
    }
    return "";
  };
  assert.deepEqual(await retainCandidate(runDir, repository, "fixture-run", step, sha, apply), { sha, ref });
  assert.deepEqual(JSON.parse(await readFile(receipt(step), "utf8")), { sha, ref });
  assert.deepEqual(commands, ["create", "-n"]);
  await assert.rejects(retainCandidate(runDir, repository, "fixture-run", "verify-1", sha, async () => { throw new Error("failed"); }),
    /could not be verified/);
  await assert.rejects(readFile(receipt("verify-1")), { code: "ENOENT" });
  await assert.rejects(retainCandidate(runDir, repository, "fixture-run", "../main", sha, apply), /Invalid frozen candidate checkpoint/);
  assert.deepEqual(await readdir(path.join(runDir, "publish")), []);
});

test("bundle-only retention records independently recoverable bytes without accessing the publisher", async context => {
  const runDir = path.join(tempDir("candidate-bundle"), "fixture-run");
  const target = path.join(runDir, "target");
  await mkdir(target, { recursive: true });
  git(target, ["init"]);
  git(target, ["commit", "--allow-empty", "-m", "candidate"]);
  const sha = git(target, ["rev-parse", "HEAD"]);
  const previous = process.env.TF4_CANDIDATE_RETENTION;
  process.env.TF4_CANDIDATE_RETENTION = "bundle";
  context.after(() => {
    if (previous === undefined) delete process.env.TF4_CANDIDATE_RETENTION;
    else process.env.TF4_CANDIDATE_RETENTION = previous;
  });
  const repository = "https://git.example.test/fixture/target";
  const retain = (step: string, commit = sha) => retainCandidate(runDir, repository, "fixture-run", step, commit,
    async () => assert.fail("bundle retention must not contact the publisher"));
  const receiptFile = (step: string) => path.join(runDir, "inventory/candidate-checkpoints", `${step}.json`);
  const bundle = "candidates/verify-0.bundle";
  const receipt = await retain("verify-0");
  const sha256 = createHash("sha256").update(await readFile(path.join(runDir, bundle))).digest("hex");
  assert.deepEqual(receipt, { sha, bundle, sha256 });
  assert.deepEqual(JSON.parse(await readFile(receiptFile("verify-0"), "utf8")), receipt);
  assert.deepEqual(await retain("verify-0"), receipt);
  git(runDir, ["clone", "--", path.join(runDir, bundle), "restored"]);
  assert.equal(git(path.join(runDir, "restored"), ["rev-parse", "HEAD"]), sha);
  await writeFile(path.join(runDir, "candidates/verify-1.bundle"), "invalid bundle");
  await assert.rejects(retain("verify-1"), /could not be verified/);
  await assert.rejects(retain("verify-2", "c".repeat(40)), /could not be verified/);
  await assert.rejects(readFile(receiptFile("verify-1")), { code: "ENOENT" });
  await assert.rejects(readFile(receiptFile("verify-2")), { code: "ENOENT" });
  assert.deepEqual((await readdir(path.join(runDir, "candidates"))).sort(), ["verify-0.bundle", "verify-1.bundle"]);
});
