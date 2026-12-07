// Exchanges per-turn POSIX workspace archives without sharing Git metadata.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { cp, lstat, mkdtemp, readdir, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const excluded = new Set([".git", "node_modules"]);

/** Stages a workspace for an AgentRun without making the original directory writable to its Pod. */
export async function stageWorkspace(workspace: string, turnDir: string) {
  await run("tar", ["-cf", path.join(turnDir, "workspace.tar"), "--exclude=.git", "--exclude=node_modules", "-C", workspace, "."]);
}

async function checkTree(root: string, directory: string) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (excluded.has(entry.name)) throw new Error("Unexpected excluded entry in agent workspace.");
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await checkTree(root, file);
    else if (entry.isSymbolicLink()) {
      const link = await readlink(file);
      const target = path.relative(root, path.resolve(directory, link));
      if (path.isAbsolute(link) || link.split(path.sep).includes("..") ||
          target.split(path.sep).some(part => excluded.has(part)))
        throw new Error("Agent workspace contains an unsafe symbolic link.");
    } else if (!entry.isFile() || (await lstat(file)).nlink !== 1) {
      throw new Error("Agent workspace contains an unsupported file type.");
    }
  }
}

async function mergeTree(source: string, destination: string) {
  const entries = await readdir(source, { withFileTypes: true });
  const kept = new Set(entries.map(entry => entry.name));
  const current = new Map((await readdir(destination, { withFileTypes: true })).map(entry => [entry.name, entry]));
  for (const name of current.keys()) {
    if (!kept.has(name) && !excluded.has(name)) await rm(path.join(destination, name), { recursive: true, force: true });
  }
  for (const entry of entries) {
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory() && current.get(entry.name)?.isDirectory()) await mergeTree(from, to);
    else {
      await rm(to, { recursive: true, force: true });
      await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    }
  }
}

/** Validates the returned archive in a fresh directory before applying edits and deletions. */
export async function collectWorkspace(workspace: string, turnDir: string) {
  const archive = path.join(turnDir, "workspace.result.tar");
  if (!(await lstat(archive)).isFile()) throw new Error("Agent workspace result is not a regular archive.");
  const scratch = await mkdtemp(path.join(tmpdir(), "tf4-workspace-"));
  try {
    await run("tar", ["-xf", archive, "--no-same-owner", "--no-same-permissions", "-C", scratch]);
    await checkTree(scratch, scratch);
    await mergeTree(scratch, workspace);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
