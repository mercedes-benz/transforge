// Makes sure generated files are fully visible on the candidate checkout before and after they are committed.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { copyFile, cp, lstat, open, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { changedPaths, git } from "./fsutil.ts";

const attempts = 3;
/** Injectable file and git operations so tests can simulate a network volume that lags behind. */
export type SettleDeps = { read: typeof readFile; copy: (from: string, to: string) => Promise<void>;
  add: (target: string, paths: readonly string[]) => void; delay: (ms: number) => Promise<unknown> };
const real: SettleDeps = {
  read: readFile,
  copy: async (from, to) => {
    await copyFile(from, to);
    const handle = await open(to, "r+");
    try { await handle.sync(); } finally { await handle.close(); }
  },
  add: (target, paths) => { git(target, ["add", "-A", "--", ...paths]); },
  delay: ms => sleep(ms),
};

/** Re-copies and fsyncs any published file whose bytes in the target differ from the draft's. */
export async function settleFiles(draft: string, target: string, files: readonly string[], deps = real) {
  for (const file of files) {
    for (let attempt = 1; ; attempt++) {
      const [wanted, actual] = await Promise.all([deps.read(path.join(draft, file)), deps.read(path.join(target, file)).catch(() => undefined)]);
      if (actual?.equals(wanted)) break;
      if (attempt === attempts) throw new Error(`Generated file ${file} did not settle in the candidate checkout.`);
      await deps.delay(200 * attempt);
      await deps.copy(path.join(draft, file), path.join(target, file));
    }
  }
}

/** Copies a generated tree into the target and verifies every file arrived intact. */
export async function copyTreeSettled(source: string, destination: string, deps = real) {
  await cp(source, destination, { recursive: true });
  const entries = await readdir(source, { recursive: true, withFileTypes: true });
  await settleFiles(source, destination, entries.filter(entry => entry.isFile())
    .map(entry => path.relative(source, path.join(entry.parentPath, entry.name))), deps);
}

const blobId = (bytes: Buffer) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

async function mismatchedBlobs(target: string, paths: readonly string[], deps: SettleDeps) {
  const staged = new Map(git(target, ["ls-files", "-s", "-z", "--", ...paths]).split("\0").filter(Boolean).map(record => {
    const [meta, file] = record.split("\t") as [string, string];
    return [file, { mode: meta.split(" ")[0], id: meta.split(" ")[1] }] as const;
  }));
  const bad: string[] = [];
  for (const file of git(target, ["diff", "--cached", "--no-renames", "--name-only", "-z", "--", ...paths]).split("\0").filter(Boolean)) {
    const entry = staged.get(file);
    const info = entry && await lstat(path.join(target, file)).catch(() => undefined);
    if (!entry || !info?.isFile() || entry.mode === "120000") continue;
    if (blobId(await deps.read(path.join(target, file))) !== entry.id) bad.push(file);
  }
  return bad;
}

/** Stages the paths and re-stages until every staged blob matches the file on disk. */
export async function settledStage(target: string, paths: readonly string[], deps = real) {
  for (let attempt = 1; ; attempt++) {
    deps.add(target, paths);
    const bad = await mismatchedBlobs(target, paths, deps);
    if (!bad.length) return;
    if (attempt === attempts) throw new Error(`Staged content for ${bad.slice(0, 5).join(", ")} does not match the generated files.`);
    await deps.delay(300 * attempt);
  }
}

/** Confirms the commit captured everything under the staged paths, then returns the new HEAD. */
export function settledHead(target: string, paths: readonly string[]) {
  if (changedPaths(target).some(file => paths.some(item => file === item || file.startsWith(`${item}/`))))
    throw new Error("Slice commit did not capture the generated files.");
  return git(target, ["rev-parse", "HEAD"]);
}
