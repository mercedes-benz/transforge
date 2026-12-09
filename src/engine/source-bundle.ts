// Checks a staged source bundle before cloning a frozen conversion checkout.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Project } from "../project/schema.ts";
import { gitAsync } from "./fsutil.ts";

async function clone(runDir: string, repo: string, commit: string) {
  await gitAsync(runDir, ["-c", "http.followRedirects=false", "clone", "--quiet", "--no-checkout", "--", repo, "source"]);
  await gitAsync(path.join(runDir, "source"), ["checkout", "--quiet", commit]);
}

/** A configured bundle never falls back to a network clone. */
export async function cloneSource(runDir: string, { repo, commit, bundleSha256 }: Project["source"], sources = "/tf4-runs/sources") {
  if (bundleSha256 === undefined) return clone(runDir, repo, commit);
  if (!/^[a-f0-9]{64}$/.test(bundleSha256)) throw new Error("Invalid source bundle SHA-256.");
  const staging = await mkdtemp(path.join(runDir, ".source-"));
  try {
    const bundle = path.join(staging, "source.bundle");
    await pipeline(createReadStream(path.join(sources, bundleSha256 + ".bundle")),
      createWriteStream(bundle, { flags: "wx", mode: 0o600 }));
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(bundle)) hash.update(chunk);
    if (hash.digest("hex") !== bundleSha256) throw new Error("Source bundle SHA-256 does not match.");
    const head = await gitAsync(staging, ["bundle", "list-heads", bundle, "HEAD"]).catch(() => "");
    if (head !== commit + " HEAD") throw new Error("Source bundle HEAD does not match the pinned commit.");
    await clone(runDir, bundle, commit);
    const checkout = path.join(runDir, "source");
    if (await gitAsync(checkout, ["rev-parse", "--verify", "HEAD"]) !== commit)
      throw new Error("Source checkout does not match the pinned commit.");
    await gitAsync(checkout, ["remote", "set-url", "origin", repo]);
  } finally { await rm(staging, { recursive: true, force: true }); }
}
