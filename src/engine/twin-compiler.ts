// Implements twin compiler.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { loadTwinPlaybook } from "../../modules/twin-browser-api/playbook.ts";
import { git, writeJson } from "./fsutil.ts";
import { runTwinMaven } from "./twin-maven.ts";
import { twinJobs } from "./twin-jobs.ts";

const exec = promisify(execFile);

/** Returns compile Twin Candidate. */
export async function compileTwinCandidate(candidate: { playbookFile: string; runDir: string; targetRoot: string; commit: string }) {
  const { gate } = await loadTwinPlaybook(candidate.playbookFile);
  const build = path.join(candidate.runDir, "compile-checkout");
  git(candidate.runDir, ["clone", "--no-local", "--no-checkout", "--", candidate.targetRoot, build]);
  git(build, ["checkout", "--detach", candidate.commit]);
  const jobs = twinJobs(candidate.runDir);
  const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
  const compile = async ({ id, tool, directory }: typeof gate[number]) => {
    const cwd = path.resolve(build, directory);
    const relative = path.relative(build, cwd);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || await realpath(cwd).catch(() => undefined) !== cwd)
      return { id, tool, passed: false, failure: "Invalid build directory." };
    const start = Date.now();
    try {
      if (jobs) {
        const passed = await jobs.build({ id, workspace: build, directory: relative, readOnly: tool === "maven" }, tool,
          tool === "maven" ? "mvn -B -Duser.home=/tmp -Dmaven.repo.local=/tmp/maven test-compile" :
            'npm ci --ignore-scripts && npm run build && mkdir -p "/workspace/$1/dist" && cp -R dist/. "/workspace/$1/dist/"');
        return { id, tool, passed, elapsedMs: Date.now() - start, ...(!passed && { failure: "Kubernetes build Job failed" }) };
      }
      if (tool === "maven") {
        const result = await runTwinMaven(cwd, ".", ["test-compile"]);
        return { id, tool, ...result, elapsedMs: Date.now() - start };
      }
      await exec("docker", ["run", "--rm", "--pull=never", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user", user,
        "--mount", `type=bind,source=${cwd},target=/workspace`, "--workdir", "/workspace", "--env", "HOME=/tmp",
        "--entrypoint", "/bin/sh", "tf4/agent-validator-browser:0.1.0", "-ec", "npm ci --ignore-scripts && npm run build"],
      { timeout: 600_000, maxBuffer: 4_000_000 });
      return { id, tool, passed: true, elapsedMs: Date.now() - start };
    } catch (error) {
      const failure = error as { code?: number | string; killed?: boolean };
      return { id, tool, passed: false, elapsedMs: Date.now() - start,
        failure: failure.killed ? "timed out" : `command failed (${failure.code ?? "unknown exit"})` };
    }
  };
  const results: Awaited<ReturnType<typeof compile>>[] = [];
  if (jobs) {
    for (const entry of gate) results.push(await compile(entry));
  } else results.push(...await Promise.all(gate.map(compile)));
  await writeJson(path.join(candidate.runDir, "compiler.json"), results);
  return results.every(result => result.passed);
}
