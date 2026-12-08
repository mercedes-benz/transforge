// Stores a content-addressed diff between two workspace archives.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { archiveDigest, restoreWorkspaceArchive } from "./workspace-transfer.ts";

const digest = /^[a-f0-9]{64}$/;

export async function recordTakeoverDiff(directory: string, captureSha: string, resumeSha: string) {
  if (!digest.test(captureSha) || !digest.test(resumeSha)) throw new Error("Invalid takeover archive digest.");
  const scratch = await mkdtemp(path.join(directory, ".diff-"));
  try {
    const trees = ["capture", "edited"];
    for (const [index, sha] of [captureSha, resumeSha].entries()) {
      const tree = path.join(scratch, trees[index]!);
      await mkdir(tree, { mode: 0o700 });
      await restoreWorkspaceArchive(tree, path.join(directory, `${sha}.tar`), sha);
    }
    const patch = path.join(scratch, "workspace.diff");
    const child = spawn("git", ["diff", "--no-index", "--binary", "--no-ext-diff", "--no-textconv", "--", ...trees],
      { cwd: scratch, env: { PATH: process.env.PATH, HOME: scratch, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: scratch },
        stdio: ["ignore", "pipe", "ignore"] });
    const status = new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", code => code === 0 || code === 1 ? resolve() : reject(new Error("Could not compute workspace diff.")));
    });
    try { await Promise.all([status, pipeline(child.stdout, createWriteStream(patch, { mode: 0o600, flags: "wx" }))]); }
    finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
    const sha = await archiveDigest(patch);
    await rename(patch, path.join(directory, `${sha}.diff`));
    return sha;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
