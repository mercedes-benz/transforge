// Implements writing the digest-bound manifest of a turn's input directory.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFileSync } from "node:fs";
import path from "node:path";
import { contextManifest, contextManifestName } from "../../images/shared/context-manifest.mjs";

const verifyingRuntimes = ["codex", "claude-code", "fake"];

export function assertContextManifestRuntime(runtime: string) {
  if (!verifyingRuntimes.includes(runtime)) throw new Error(`Context manifest verification is not supported for runtime ${runtime}.`);
}

/** Fails closed on symlinks, special files and oversize inputs; returns the digest the container must verify. */
export function writeContextManifest(inputDir: string) {
  const { text, sha256 } = contextManifest(inputDir);
  writeFileSync(path.join(inputDir, contextManifestName), text);
  return sha256;
}
