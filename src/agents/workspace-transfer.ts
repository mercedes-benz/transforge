// Exchanges per-turn POSIX workspace archives without sharing Git metadata.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, mkdtemp, open, readdir, readlink, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { checkFiles } from "./turn-policy.ts";
import { executionPolicy } from "../config/env.ts";

const run = promisify(execFile);
const excluded = new Set([".git", "node_modules"]);

/** Stages a workspace for an AgentRun without making the original directory writable to its Pod. */
export async function stageWorkspace(workspace: string, turnDir: string) {
  await archiveWorkspace(workspace, path.join(turnDir, "workspace.tar"));
}

export async function archiveWorkspace(workspace: string, archive: string) {
  await run("tar", ["-cf", archive, "--exclude=.git", "--exclude=node_modules", "-C", workspace, "."]);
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
  await restoreWorkspaceArchive(workspace, path.join(turnDir, "workspace.result.tar"));
}

export async function archiveDigest(archive: string) {
  const file = await open(archive, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Agent workspace result is not a regular archive.");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  } finally { await file.close(); }
}

export async function restoreWorkspaceArchive(workspace: string, archive: string, expectedDigest?: string) {
  const info = await lstat(archive), limits = executionPolicy().limits;
  if (!info.isFile()) throw new Error("Agent workspace result is not a regular archive.");
  if (info.size > limits.codeBytes + limits.files * 2048) throw new Error("Agent workspace archive exceeds execution policy.");
  const scratch = await mkdtemp(path.join(tmpdir(), "tf4-workspace-"));
  try {
    const tree = path.join(scratch, "tree");
    await mkdir(tree);
    let source = archive;
    if (expectedDigest !== undefined) {
      source = path.join(scratch, "archive.tar");
      await copyFile(archive, source, constants.COPYFILE_EXCL);
      if (await archiveDigest(source) !== expectedDigest) throw new Error("Workspace archive digest changed.");
    }
    await run("tar", ["-xf", source, "--no-same-owner", "--no-same-permissions", "-C", tree]);
    await checkTree(tree, tree);
    await checkFiles([tree], limits);
    await mergeTree(tree, workspace);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

/** Publishes only a validated, content-addressed workspace snapshot. */
export async function sealWorkspaceArchive(directory: string, write: (archive: string) => Promise<void>) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(path.join(directory, ".capture-"));
  try {
    const archive = path.join(scratch, "workspace.tar");
    await write(archive);
    const sha256 = await archiveDigest(archive);
    const tree = path.join(scratch, "tree");
    await mkdir(tree);
    await restoreWorkspaceArchive(tree, archive, sha256);
    await rename(archive, path.join(directory, `${sha256}.tar`));
    return sha256;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
