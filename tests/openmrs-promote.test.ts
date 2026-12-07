// Tests openmrs promote.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promoteClinicalCandidate } from "../projects/openmrs-promote.ts";
import { git } from "../src/engine/fsutil.ts";
import { tempDir } from "./helpers.ts";

test("clinical promotion installs only validated source and its build, and restores the preceding release on restart failure", async context => {
  const repo = tempDir("clinical-release");
  const destination = path.join(repo, "targets", "openmrs-clinical");
  const runDir = path.join(repo, "runs", "openmrs-test");
  const targetRoot = path.join(runDir, "target");
  const checkout = path.join(runDir, "compile-checkout");
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(destination, "previous.txt"), "previous");
  await mkdir(path.join(targetRoot, "backend"), { recursive: true });
  await writeFile(path.join(targetRoot, "backend", "source.txt"), "candidate");
  git(targetRoot, ["init"]);
  git(targetRoot, ["add", "backend/source.txt"]);
  git(targetRoot, ["commit", "-m", "candidate"]);
  const commit = git(targetRoot, ["rev-parse", "HEAD"]);
  await writeFile(path.join(targetRoot, "unused.txt"), "not in the commit");
  git(runDir, ["clone", "--", targetRoot, checkout]);
  await mkdir(path.join(checkout, "backend", "target"));
  await writeFile(path.join(checkout, "backend", "target", "candidate.jar"), "build");
  const candidate = { runDir, targetRoot, commit, runId: "openmrs-test", sourceRoot: "", projectFile: "", playbookFile: "" };
  const original = process.env.TF4_OPENMRS_RESTART_EXECUTABLE;
  context.after(() => {
    if (original === undefined) delete process.env.TF4_OPENMRS_RESTART_EXECUTABLE;
    else process.env.TF4_OPENMRS_RESTART_EXECUTABLE = original;
  });
  process.env.TF4_OPENMRS_RESTART_EXECUTABLE = "/bin/false";
  await assert.rejects(promoteClinicalCandidate(candidate), /restored release could not be restarted/);
  assert.equal(await readFile(path.join(destination, "previous.txt"), "utf8"), "previous");

  const second = path.join(repo, "runs", "openmrs-second");
  await mkdir(second);
  git(second, ["clone", "--", checkout, "compile-checkout"]);
  await mkdir(path.join(second, "compile-checkout", "backend", "target"));
  await writeFile(path.join(second, "compile-checkout", "backend", "target", "candidate.jar"), "build");
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }));
  process.env.TF4_OPENMRS_RESTART_EXECUTABLE = "/bin/true";
  await promoteClinicalCandidate({ ...candidate, runDir: second });
  assert.equal(await readFile(path.join(destination, "backend", "source.txt"), "utf8"), "candidate");
  assert.equal(await readFile(path.join(destination, "backend", "target", "candidate.jar"), "utf8"), "build");
  await assert.rejects(readFile(path.join(destination, "unused.txt")), { code: "ENOENT" });
  assert.deepEqual(JSON.parse(await readFile(path.join(second, "promotion.json"), "utf8")), { commit, port: 18302, passed: true });
});
