// Implements assets.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AssetPolicy } from "../project/resolve.ts";

async function walk(root: string, relative = ""): Promise<string[]> {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.filter(entry => entry.name !== "node_modules" && entry.name !== ".git").map(entry =>
    entry.isDirectory() ? walk(root, path.join(relative, entry.name)) : entry.isFile() ? [path.join(relative, entry.name)] : []));
  return nested.flat();
}
const media = /\.(?:png|gif|jpe?g|webp|wav|mp3|ogg)$/i;

/** original-recreation forbids shipping salvaged media; decoded-original requires shipped media to trace to it. */
export async function checkAssetPolicy(buildOutput: string, policy: AssetPolicy, salvagedMediaHashes: Set<string>, skipTopLevel: string[] = []): Promise<string[]> {
  const offenders: string[] = [];
  for (const file of (await walk(buildOutput)).filter(item => media.test(item) && !skipTopLevel.includes(item.split(path.sep)[0] ?? ""))) {
    const traced = salvagedMediaHashes.has(createHash("sha256").update(await readFile(path.join(buildOutput, file))).digest("hex"));
    if (traced === (policy === "original-recreation")) offenders.push(file);
  }
  return offenders.length ? [policy === "original-recreation"
    ? `original-recreation forbids shipping salvaged media: ${offenders.slice(0, 8).join(", ")}.`
    : `decoded-original requires shipped media to trace to salvaged output: ${offenders.slice(0, 8).join(", ")}.`] : [];
}
