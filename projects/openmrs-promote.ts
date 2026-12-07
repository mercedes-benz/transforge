// Implements openmrs promote.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { access, cp, lstat, mkdir, readdir, realpath, rename } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { git, writeJson } from "../src/engine/fsutil.ts";
import type { TwinCandidate } from "../src/engine/twin-generation.ts";

const exec = promisify(execFile);

/** Promote Clinical Candidate. */
export async function promoteClinicalCandidate(candidate: TwinCandidate) {
  const restart = process.env.TF4_OPENMRS_RESTART_EXECUTABLE;
  if (!restart || !path.isAbsolute(restart))
    throw new Error("Configure TF4_OPENMRS_RESTART_EXECUTABLE for the local OpenMRS service before promotion.");
  await access(restart, 1);
  const repo = path.join(path.dirname(candidate.runDir), "..");
  const destination = path.join(repo, "targets", "openmrs-clinical");
  if (await realpath(destination) !== destination)
    throw new Error("The OpenMRS deployment target must not be a symlink.");
  const checkout = path.join(candidate.runDir, "compile-checkout");
  if (git(checkout, ["rev-parse", "HEAD"]) !== candidate.commit || git(checkout, ["status", "--porcelain", "--untracked-files=no"]))
    throw new Error("The deployable build does not match the validated candidate commit.");

  const next = path.join(candidate.runDir, "release");
  const backup = path.join(candidate.runDir, "previous-release");
  await mkdir(next);
  for (const file of git(candidate.targetRoot, ["ls-tree", "-rz", "--name-only", candidate.commit]).split("\0").filter(Boolean)) {
    const source = path.join(candidate.targetRoot, file);
    if (await realpath(source) !== source || !(await lstat(source)).isFile())
      throw new Error("The candidate contains a nonregular release file.");
    const target = path.join(next, file);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target);
  }
  const build = path.join(checkout, "backend", "target");
  const jars = (await readdir(build)).filter(file => /^[a-zA-Z0-9._-]+\.jar$/.test(file));
  if (jars.length !== 1 || !jars[0] || !(await lstat(path.join(build, jars[0]))).isFile())
    throw new Error("The validated production JAR is unavailable.");
  await mkdir(path.join(next, "backend", "target"), { recursive: true });
  await cp(path.join(build, jars[0]), path.join(next, "backend", "target", jars[0]));
  const restartService = async () => {
    try { await exec(restart, [destination, "18302"], { timeout: 60_000 }); }
    catch { throw new Error("The local OpenMRS restart executable failed."); }
    for (let attempt = 0; attempt < 30; attempt++) {
      if (await fetch("http://127.0.0.1:18302/actuator/health", { redirect: "error", signal: AbortSignal.timeout(1000) })
        .then(response => response.ok).catch(() => false)) return;
      await setTimeout(1000);
    }
    throw new Error("OpenMRS did not become healthy on port 18302 after restart.");
  };
  await rename(destination, backup);
  try {
    await rename(next, destination);
    await restartService();
  } catch (error) {
    if (await lstat(destination).catch(() => undefined)) await rename(destination, next);
    await rename(backup, destination);
    await restartService().catch(() => { throw new Error("OpenMRS promotion failed and the restored release could not be restarted."); });
    throw error;
  }
  await writeJson(path.join(candidate.runDir, "promotion.json"), { commit: candidate.commit, port: 18302, passed: true });
}
