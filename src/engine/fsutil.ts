// Implements fsutil.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile, execFileSync } from "node:child_process";
import { chmod, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const gitArgs = (args: string[]) => ["-c", "user.name=tf4", "-c", "user.email=tf4@localhost", "-c", "commit.gpgsign=false", ...args];
/** Defines git. */
export const git = (cwd: string, args: string[]) => execFileSync("git", gitArgs(args),
  { cwd, encoding: "utf8", maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "pipe"] }).trim();

const exec = promisify(execFile);
/** Returns git Async. */
export async function gitAsync(cwd: string, args: string[]) {
  const pending = exec("git", gitArgs(args), { cwd, encoding: "utf8", maxBuffer: 64_000_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  pending.child.stdin?.end();
  return (await pending).stdout.trim();
}

/** Make Writable. */
export async function makeWritable(directory: string) {
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) await makeWritable(path.join(directory, entry.name));
  await chmod(directory, 0o755).catch(() => undefined);
}
/** Returns remove Tree. */
export async function removeTree(directory: string) { await makeWritable(directory); await rm(directory, { recursive: true, force: true }); }

async function lock(directory: string) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await lock(full); else await chmod(full, 0o444);
  }
  await chmod(directory, 0o555);
}
/** Replace `destination` with a read-only copy of `source`. */
export async function mountReadOnly(source: string, destination: string) {
  await removeTree(destination);
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true });
  await lock(destination);
}
/** Write Json. */
export const writeJson = (file: string, value: unknown) => mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, JSON.stringify(value, null, 2)));

/** Returns changed Paths. */
export function changedPaths(cwd: string) {
  const status = execFileSync("git", ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], {
    cwd, encoding: "utf8", maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "pipe"],
  });
  return status.split("\0").filter(Boolean).map(record => record.slice(3));
}

/** `web/**` matches the web tree, `**` everything, anything else is an exact path. */
export function withinScopes(file: string, scopes: string[]) {
  return scopes.some(scope => scope === "**" || (scope.endsWith("/**") ? file === scope.slice(0, -3) || file.startsWith(scope.slice(0, -2)) : file === scope));
}
