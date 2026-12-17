// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const commands = {
  maven: ["mvn", ["-B", "test-compile"]],
  npm: ["npm", ["run", "build"]],
} as const;

/** Returns compile Gate. */
export async function compileGate(root: string, checks: { id: string; tool: keyof typeof commands; directory: string }[], env: NodeJS.ProcessEnv) {
  return Promise.all(checks.map(async ({ id, tool, directory }) => {
    const cwd = path.resolve(root, directory);
    const relative = path.relative(path.resolve(root), cwd);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("Build folder must be inside the target checkout.");
    const [command, args] = commands[tool];
    const start = Date.now();
    try {
      await exec(command, args, { cwd, env, timeout: 600_000, maxBuffer: 4_000_000 });
      return { id, tool, passed: true, elapsedMs: Date.now() - start };
    } catch (error) {
      const failure = error as { code?: number | string; killed?: boolean };
      return { id, tool, passed: false, elapsedMs: Date.now() - start,
        failure: failure.killed ? "timed out" : `command failed (${failure.code ?? "unknown exit"})` };
    }
  }));
}
