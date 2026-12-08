// Retains a frozen candidate on the run volume without Git credentials.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { gitAsync } from "./fsutil.ts";

/** Stores a self-contained, independently recoverable candidate bundle. */
export async function retainCandidateBundle(runDir: string, step: string, sha: string) {
  const bundle = `candidates/${step}.bundle`;
  const destination = path.join(runDir, bundle);
  const workspace = path.join(runDir, "target");
  const root = path.dirname(destination);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(path.join(root, ".verify-"));
  const scratch = path.join(staging, "candidate.bundle");
  try {
    if (await gitAsync(workspace, ["rev-parse", "--verify", "HEAD"]) !== sha) throw new Error();
    const existing = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing && !existing.isFile()) throw new Error();
    const file = existing ? destination : scratch;
    if (!existing) await gitAsync(workspace, ["bundle", "create", file, "HEAD"]);
    await gitAsync(staging, ["init", "--bare", "--template=", "verify"]);
    await gitAsync(path.join(staging, "verify"), ["bundle", "verify", file]);
    await gitAsync(staging, ["clone", "--bare", "--no-local", "--", file, "recovered"]);
    if (await gitAsync(path.join(staging, "recovered"), ["rev-parse", "--verify", "HEAD"]) !== sha) throw new Error();
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    if (!existing) await rename(scratch, destination);
    return { sha, bundle, sha256 };
  } catch {
    throw new Error("Frozen candidate bundle could not be verified.");
  } finally { await rm(staging, { recursive: true, force: true }); }
}
