// Implements provenance.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { changedPaths, git } from "./fsutil.ts";

const commitHash = /^[a-f0-9]{40}$/;
const tuneable = /^(?:skills\/(?:[^/]+\.md|[a-z0-9-]+\/SKILL\.md)|prompts\/(?:(?:layouts|partials)\/)?[^/]+\.hbs|(?:projects\/)?playbooks\/.+)$/;
const gitBytes = (cwd: string, args: string[]) => execFileSync("git", args, {
  cwd, maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "pipe"],
});

/** Returns config Revision. */
export function configRevision(repo?: string) {
  if (!repo) return;
  try {
    if (changedPaths(repo).length === 0) return git(repo, ["rev-parse", "--verify", "HEAD"]);
  } catch { return; }
}

/** Is Tuning Revision. */
export function isTuningRevision(repo: string, recorded: unknown) {
  if (typeof recorded !== "string" || !commitHash.test(recorded)) return false;
  try {
    const current = configRevision(repo);
    if (!current || current === recorded) return false;
    git(repo, ["merge-base", "--is-ancestor", recorded, current]);
    const changed = gitBytes(repo, ["diff", "--name-only", "--no-renames", "-z", recorded, current, "--"]).toString().split("\0").filter(Boolean);
    return changed.length > 0 && changed.every(file => tuneable.test(file));
  } catch { return false; }
}

/** Returns generated Target Fingerprint. */
export async function generatedTargetFingerprint(target: string) {
  if (await realpath(target) !== target || git(target, ["rev-parse", "--show-toplevel"]) !== target)
    throw new Error("Not a generated target checkout.");
  const hash = createHash("sha256");
  const field = (value: Buffer | string) => hash.update(`${Buffer.byteLength(value)}:`).update(value);
  field(git(target, ["rev-parse", "--verify", "HEAD"]));
  field(gitBytes(target, ["diff", "--binary", "--no-ext-diff", "--no-textconv", "HEAD", "--"]));
  const untracked = gitBytes(target, ["ls-files", "-z", "--others", "--exclude-standard"]).toString().split("\0").filter(Boolean).sort();
  for (const file of untracked) {
    const resolved = path.resolve(target, file);
    if (!resolved.startsWith(target + path.sep) || await realpath(resolved) !== resolved || !(await lstat(resolved)).isFile())
      throw new Error("Untracked target output is not a regular file.");
    field(file);
    field(await readFile(resolved));
  }
  return hash.digest("hex");
}

/** Is Recorded Candidate. */
export async function isRecordedCandidate(target: string, commit: unknown) {
  if (typeof commit !== "string" || !commitHash.test(commit)) return false;
  try {
    return await realpath(target) === target && git(target, ["rev-parse", "--show-toplevel"]) === target &&
      git(target, ["rev-parse", "--verify", "HEAD"]) === commit && changedPaths(target).length === 0;
  } catch { return false; }
}
