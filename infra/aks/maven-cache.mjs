// Audits and imports checksum-bound additions to the offline Maven catalog.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { URL, pathToFileURL } from "node:url";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const hash = /^[a-f0-9]{64}$/;
const segment = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/;
const versionPin = /^\d[\w.+-]{0,99}$/;
const maxFile = 32 * 1024 * 1024;
const maxBundle = 100 * 1024 * 1024;
const maxAuditAge = 24 * 60 * 60 * 1000;
const tracking = "_remote.repositories";
const mirrorId = "central-mirror";
const sorted = values => [...values].sort();

async function regular(file, max = maxFile) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > max) throw new Error("Expected a bounded regular input file.");
  return readFile(file);
}

function artifact(relative) {
  const parts = relative.split("/");
  if (parts.length < 4 || parts.length > 16 || !parts.slice(0, -3).every(p => /^[A-Za-z0-9_-]+$/.test(p)) ||
      !parts.slice(-3, -1).every(p => segment.test(p)))
    throw new Error("Invalid Maven repository path.");
  const [name, version, file] = parts.slice(-3);
  if (!versionPin.test(version) || /snapshot/i.test(version)) throw new Error("Expected an exact Maven version.");
  if (file !== tracking && !["jar", "pom"].some(ext => file === `${name}-${version}.${ext}`))
    throw new Error("Unexpected Maven repository file.");
  return { name: parts.slice(0, -3).join(".") + ":" + name, version, file, relative };
}

async function bundle(root, manifest, expected) {
  if (!hash.test(expected) || await realpath(root) !== path.resolve(root)) throw new Error("Invalid staging path or hash.");
  const bytes = await regular(manifest, 256_000);
  if (sha256(bytes) !== expected) throw new Error("Delta manifest SHA-256 mismatch.");
  const entries = new Map();
  let size = 0;
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) {
    const match = /^([a-f0-9]{64}) +([^\s]+)$/.exec(line);
    if (!match || entries.has(match[2]) || entries.size >= 512) throw new Error("Invalid delta manifest.");
    const item = artifact(match[2]);
    const file = path.join(root, item.relative);
    if (await realpath(file) !== path.resolve(file)) throw new Error("Symlinks are not allowed in a delta.");
    const data = await regular(file);
    size += data.length;
    if (sha256(data) !== match[1] || size > maxBundle) throw new Error("Delta checksum or size mismatch.");
    entries.set(item.relative, { ...item, data, sha256: match[1] });
  }
  let count = 0;
  async function inspect(dir, prefix = "") {
    if (prefix.split("/").length > 16) throw new Error("Invalid staging directory depth.");
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      if (++count > 4096) throw new Error("Delta directory is too large.");
      if (entry.isDirectory() && segment.test(entry.name)) await inspect(path.join(dir, entry.name), relative + "/");
      else if (!entry.isFile() || !entries.has(relative)) throw new Error("Unlisted or irregular staged file.");
    }
  }
  await inspect(root);
  const artifacts = sorted(entries.keys()).map(p => entries.get(p)).filter(item => item.file !== tracking);
  if (!artifacts.length || [...entries.values()].some(item => item.file === tracking &&
      !artifacts.some(other => path.dirname(other.relative) === path.dirname(item.relative))))
    throw new Error("Expected actual Maven artifacts for each staged tracking file.");
  return artifacts;
}

function reviewedLicenses(value, keys) {
  const allowed = ["Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "EDL-1.0", "EPL-2.0", "MIT", "MIT-0"];
  if (!Array.isArray(value) || value.length !== keys.size) throw new Error("Incomplete license review.");
  const rows = new Map();
  for (const row of value) {
    if (!row || Object.keys(row).sort().join(",") !== "coordinate,evidence,license" ||
        !keys.has(row.coordinate) || rows.has(row.coordinate) || !allowed.includes(row.license) ||
        typeof row.evidence !== "string" || !/^[^\p{C}]{1,500}$/u.test(row.evidence.trim()))
      throw new Error("Missing license evidence or license outside this import policy.");
    rows.set(row.coordinate, row);
  }
  return sorted(rows.keys()).map(key => rows.get(key));
}

async function response(request, url, options) {
  const reply = await request(url, { ...options, redirect: "error", signal: globalThis.AbortSignal.timeout(20_000) });
  if (!reply.ok || !reply.body) throw new Error("An artifact or advisory source was unavailable.");
  const chunks = [];
  let length = 0;
  for await (const chunk of reply.body) {
    length += chunk.length;
    if (length > maxFile) throw new Error("Artifact or advisory response exceeded its limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function cleanOsv(results, queries) {
  return Array.isArray(results) && results.length === queries.length && results.every(row => row &&
    typeof row === "object" && !Array.isArray(row) && Object.keys(row).every(key => key === "vulns") &&
    (!("vulns" in row) || Array.isArray(row.vulns) && row.vulns.length === 0));
}

/** Checks every staged artifact against the approved mirror and every coordinate against OSV. */
export async function auditMavenDelta(root, manifest, manifestSha256, licenses, licenseSha256, mirror, request = globalThis.fetch) {
  const artifacts = await bundle(root, manifest, manifestSha256);
  const licenseBytes = await regular(licenses, 256_000);
  if (!hash.test(licenseSha256) || sha256(licenseBytes) !== licenseSha256) throw new Error("License review SHA-256 mismatch.");
  const coordinates = new Map(artifacts.map(({ name, version }) => [name + ":" + version, { name, version }]));
  const licenseReview = reviewedLicenses(JSON.parse(licenseBytes), coordinates);
  if (!/^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._/-]*)?$/.test(mirror))
    throw new Error("Expected a reviewed credential-free HTTPS mirror.");
  const base = new URL(mirror.replace(/\/?$/, "/"));
  for (const item of artifacts) {
    if (sha256(await response(request, new URL(item.relative, base))) !== item.sha256)
      throw new Error("Staged artifact differs from the approved mirror.");
  }
  const queries = sorted(coordinates.keys()).map(key => {
    const { name, version } = coordinates.get(key);
    return { package: { name, ecosystem: "Maven" }, version };
  });
  const osv = JSON.parse(await response(request, "https://api.osv.dev/v1/querybatch", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ queries }),
  }));
  if (!cleanOsv(osv?.results, queries))
    throw new Error("OSV found advisories or returned incomplete evidence; import refused.");
  return { version: 1, auditedAt: new Date().toISOString(), manifestSha256, licenseSha256, mirror: base.href,
    licenseReview, osv: { queries, results: osv.results },
    artifacts: artifacts.map(({ relative, sha256 }) => ({ relative, sha256 })) };
}

async function optional(file) {
  try { return await regular(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function checkDirectory(root, folder) {
  let dir = root;
  for (const segment of folder.split("/")) {
    dir = path.join(dir, segment);
    try { if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid Maven catalog directory."); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

/** Applies only the independently approved receipt, without executing staged artifacts or using network. */
export async function applyMavenDelta(root, manifest, receiptFile, expected, cache) {
  const bytes = await regular(receiptFile, 1_000_000);
  if (!hash.test(expected) || sha256(bytes) !== expected) throw new Error("Approved receipt SHA-256 mismatch.");
  const receipt = JSON.parse(bytes);
  const auditedAt = Date.parse(receipt?.auditedAt);
  const age = Date.now() - auditedAt;
  if (!Number.isFinite(age) || age < 0 || age > maxAuditAge) throw new Error("Audit receipt is expired or invalid.");
  if (receipt.version !== 1 || !hash.test(receipt.licenseSha256) || !Array.isArray(receipt.osv?.queries) ||
      !cleanOsv(receipt.osv.results, receipt.osv.queries))
    throw new Error("Expected a clean audit receipt.");
  const artifacts = await bundle(root, manifest, receipt.manifestSha256);
  const coords = new Map(artifacts.map(({ name, version }) => [name + ":" + version, true]));
  reviewedLicenses(receipt.licenseReview, coords);
  if (JSON.stringify(sorted(coords.keys())) !== JSON.stringify(receipt.osv.queries.map(({ package: pkg, version }) =>
    pkg.ecosystem === "Maven" ? pkg.name + ":" + version : null)) ||
      JSON.stringify(receipt.artifacts) !== JSON.stringify(artifacts.map(({ relative, sha256 }) => ({ relative, sha256 }))))
    throw new Error("Receipt does not cover the delta.");
  if (!path.isAbsolute(cache) || await realpath(cache) !== cache) throw new Error("Expected a real absolute cache path.");
  const lock = path.join(cache, ".tf4-maven-import");
  await mkdir(lock);
  try {
    const pending = [];
    const metadata = new Map();
    for (const item of artifacts) {
      const folder = path.dirname(item.relative);
      await checkDirectory(cache, folder);
      const file = path.join(cache, item.relative);
      const present = await optional(file);
      if (present && sha256(present) !== item.sha256) throw new Error("Refusing to replace a different cached artifact.");
      if (!present) pending.push({ file, data: item.data });
      const index = path.join(cache, folder, tracking);
      const row = `${item.file}>${mirrorId}=`;
      if (!metadata.has(index)) metadata.set(index, new Set((await optional(index))?.toString("utf8").split("\n").filter(Boolean)));
      metadata.get(index).add(row);
    }
    for (const [i, { file, data }] of pending.entries()) {
      await mkdir(path.dirname(file), { recursive: true });
      const staged = path.join(lock, "artifact-" + i);
      await writeFile(staged, data, { flag: "wx", mode: 0o644 });
      await rename(staged, file);
    }
    let i = 0;
    for (const [file, rows] of metadata) {
      const staged = path.join(lock, "tracking-" + i++);
      await writeFile(staged, sorted(rows).join("\n") + "\n", { flag: "wx", mode: 0o644 });
      await rename(staged, file);
    }
    return { receiptSha256: expected, recorded: artifacts.length, added: pending.length };
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

const entry = process.argv[1] && await realpath(process.argv[1]).catch(() => undefined);
if (entry && pathToFileURL(entry).href === import.meta.url) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode === "audit" && args.length === 6) console.log(JSON.stringify(await auditMavenDelta(...args)));
    else if (mode === "apply" && args.length === 5) console.log(JSON.stringify(await applyMavenDelta(...args)));
    else throw new Error("Expected audit <delta> <manifest> <manifest-sha> <licenses> <licenses-sha> <mirror> or apply <delta> <manifest> <receipt> <receipt-sha> <cache>.");
  } catch (error) {
    console.error(error.code ? "Maven import I/O failed: " + error.code : error.message);
    process.exitCode = 1;
  }
}
