// Exercises verified source checkout with a real Git bundle.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gitAsync } from "../src/engine/fsutil.ts";
import { cloneSource } from "../src/engine/source-bundle.ts";

test("checks out the pinned bundle offline and fails closed on an absent, altered, or wrong-HEAD bundle", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tf4-source-"));
  try {
    const [origin, sources, run] = ["origin", "sources", "run"].map(name => path.join(root, name)) as [string, string, string];
    await Promise.all([origin, sources, run].map(dir => mkdir(dir)));
    await gitAsync(origin, ["init", "-q"]);
    await writeFile(path.join(origin, "input.txt"), "pinned\n");
    await gitAsync(origin, ["add", "input.txt"]);
    await gitAsync(origin, ["commit", "-qm", "pinned"]);
    const commit = await gitAsync(origin, ["rev-parse", "HEAD"]);
    const staged = path.join(sources, "staged.bundle");
    await gitAsync(origin, ["bundle", "create", staged, "HEAD"]);
    const bundleSha256 = createHash("sha256").update(await readFile(staged)).digest("hex");
    const file = path.join(sources, bundleSha256 + ".bundle");
    const config = { repo: "https://unreachable.invalid/repo.git", commit, bundleSha256 };
    await assert.rejects(cloneSource(run, config, sources), { code: "ENOENT" });
    await rename(staged, file);
    await assert.rejects(cloneSource(run, { ...config, commit: "0".repeat(40) }, sources), /HEAD does not match/);
    await cloneSource(run, config, sources);
    assert.equal(await readFile(path.join(run, "source", "input.txt"), "utf8"), "pinned\n");
    assert.equal(await gitAsync(path.join(run, "source"), ["rev-parse", "HEAD"]), commit);
    await writeFile(file, "tampered");
    await assert.rejects(cloneSource(run, config, sources), /SHA-256 does not match/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
