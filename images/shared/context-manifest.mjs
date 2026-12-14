// Implements the digest-bound input manifest that agent containers verify before any model call.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirs, writeOutputs } from "./contract.mjs";

export const contextManifestName = "context-manifest.json";
export const maxContextFiles = 5000;
export const maxContextBytes = 256 * 1024 * 1024;
const sha256 = data => createHash("sha256").update(data).digest("hex");

function collect(root, relative, files, totals) {
  for (const entry of readdirSync(relative ? `${root}/${relative}` : root, { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (!relative && entry.name === contextManifestName) continue;
    const stat = lstatSync(`${root}/${name}`);
    if (stat.isSymbolicLink()) throw new Error("Context contains a symbolic link.");
    if (stat.isDirectory()) { collect(root, name, files, totals); continue; }
    if (!stat.isFile()) throw new Error("Context contains a non-regular file.");
    totals.bytes += stat.size;
    if (files.length >= maxContextFiles || totals.bytes > maxContextBytes) throw new Error("Context exceeds the manifest limits.");
    files.push({ path: name, sha256: sha256(readFileSync(`${root}/${name}`)), bytes: stat.size });
  }
}

function listFiles(inputDir) {
  const files = [];
  collect(inputDir, "", files, { bytes: 0 });
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** The manifest text and the digest of its exact bytes. */
export function contextManifest(inputDir) {
  const text = JSON.stringify({ version: 1, files: listFiles(inputDir) });
  return { text, sha256: sha256(text) };
}

/** An empty expected digest disables the check; otherwise the directory must match the manifest exactly. */
export function verifyContextManifest(inputDir, expectedSha256) {
  if (!expectedSha256) return;
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) throw new Error("Invalid context manifest digest.");
  const file = `${inputDir}/${contextManifestName}`;
  if (!lstatSync(file).isFile()) throw new Error("Context manifest is not a regular file.");
  const bytes = readFileSync(file);
  if (sha256(bytes) !== expectedSha256) throw new Error("Context manifest digest mismatch.");
  const listed = JSON.parse(bytes.toString("utf8"));
  const normalized = JSON.stringify({ version: 1, files: Array.isArray(listed.files) ? listed.files.map(({ path, sha256: digest, bytes: size }) => ({ path, sha256: digest, bytes: size })) : [] });
  if (listed.version !== 1 || normalized !== JSON.stringify({ version: 1, files: listFiles(inputDir) })) throw new Error("Context does not match its manifest.");
}

/** Runs before any model call: on mismatch writes a fixed failed result and receipt and exits non-zero. */
export function enforceContextManifest(runtime, { env = process.env, inputDir = dirs.input, outputDir = dirs.output, model = () => runtime, exit = process.exit } = {}) {
  const startedAt = new Date().toISOString();
  try { verifyContextManifest(inputDir, env.TF4_CONTEXT_MANIFEST_SHA256 ?? ""); return; } catch { /* reported below without detail */ }
  writeOutputs({ status: "failed", summary: "Context manifest verification failed.",
    receipt: { runtime, model: model(), usage: { input: 0, cached: 0, output: 0 }, startedAt, finishedAt: new Date().toISOString() } }, outputDir);
  exit(1);
}
