// Implements content-addressed reuse of candidate build outputs keyed by the exact inputs that produced them.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export type CacheKind = "web" | "backend";
export type CacheState = "hit" | "miss" | "off";
export interface CacheReceipt { web: CacheState; backend: CacheState; webKey?: string; backendKey?: string }
export const maxEntryBytes: Record<CacheKind, number> = { web: 200_000_000, backend: 300_000_000 };
const keepEntries = 50;
const keyPattern = /^[a-f0-9]{64}$/;
const shareLabel = z.string().regex(/^[a-z0-9]([-a-z0-9]{1,61}[a-z0-9])?$/);

export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

const gitOutput = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "ignore"] }).trim();

export function treeHash(targetDir: string, candidateSha: string, subdir: string) {
  try { return gitOutput(targetDir, ["rev-parse", `${candidateSha}:${subdir}`]); } catch { return undefined; }
}

/** A key exists only when its tree exists; every input that can change the output is part of it. */
export function cacheKeys(input: { targetDir: string; candidateSha: string; builderImage: string; npmCatalog?: string; mavenCatalog?: string }) {
  const web = treeHash(input.targetDir, input.candidateSha, "web"), backend = treeHash(input.targetDir, input.candidateSha, "backend");
  return {
    web: web && sha256(JSON.stringify(["web", web, input.builderImage, sha256(input.npmCatalog ?? "")])),
    backend: backend && sha256(JSON.stringify(["backend", backend, input.builderImage, sha256(input.mavenCatalog ?? "")])),
  };
}

/** Settings of the feature; absent when the worker has no cache directory or no read-only dependency share configured. */
export function buildCacheSettings(env: NodeJS.ProcessEnv = process.env) {
  const dir = env.TF4_BUILD_CACHE_DIR;
  if (dir && !path.isAbsolute(dir)) throw new Error("TF4_BUILD_CACHE_DIR must be an absolute path.");
  const share = env.TF4_VERIFY_BUILD_CACHE_SHARE, secret = env.TF4_VERIFY_BUILD_CACHE_SECRET;
  if (Boolean(share) !== Boolean(secret)) throw new Error("TF4_VERIFY_BUILD_CACHE_SHARE and TF4_VERIFY_BUILD_CACHE_SECRET must be set together.");
  return { dir, ...(share && secret && { cacheVolume: { share: shareLabel.parse(share), secret: shareLabel.parse(secret) } }) };
}

/** A per-project store of verified tar entries; another project's directory is never read. */
export class BuildCache {
  private readonly root: string;
  constructor(dir: string, project: string) { this.root = path.join(dir, sha256(project)); }
  private file(kind: CacheKind, key: string, extension: string) {
    if (!keyPattern.test(key)) throw new Error("Invalid build cache key.");
    return path.join(this.root, kind, `${key}.${extension}`);
  }

  async read(kind: CacheKind, key: string) {
    const [data, digest] = await Promise.all([this.file(kind, key, "tar"), this.file(kind, key, "sha256")].map(file => readFile(file).catch(() => undefined)));
    if (!data || !digest) return;
    if (data.length > maxEntryBytes[kind] || sha256(data) !== digest.toString().trim()) {
      await Promise.all([this.file(kind, key, "tar"), this.file(kind, key, "sha256")].map(file => rm(file, { force: true })));
      return;
    }
    return data;
  }

  async write(kind: CacheKind, key: string, data: Uint8Array) {
    if (!data.length || data.length > maxEntryBytes[kind]) return false;
    const directory = path.join(this.root, kind);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const suffix = randomBytes(6).toString("hex");
    for (const [extension, content] of [["tar", data], ["sha256", sha256(data)]] as const) {
      const final = this.file(kind, key, extension), temporary = `${final}.${suffix}.tmp`;
      await writeFile(temporary, content, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, final);
    }
    await this.prune(kind);
    return true;
  }

  private async prune(kind: CacheKind) {
    const directory = path.join(this.root, kind);
    const entries = await Promise.all((await readdir(directory)).filter(name => name.endsWith(".tar")).map(async name =>
      ({ name, mtime: (await stat(path.join(directory, name))).mtimeMs })));
    for (const { name } of entries.sort((a, b) => b.mtime - a.mtime).slice(keepEntries))
      await Promise.all([name, name.replace(/\.tar$/, ".sha256")].map(file => rm(path.join(directory, file), { force: true })));
  }
}

/** Which parts of the candidate changed since the previous verified commit; with no previous commit everything did. */
export function changedModules(targetDir: string, fromSha: string | undefined, toSha: string) {
  const owners = gitOutput(targetDir, ["ls-tree", "-r", "--name-only", toSha, "--", "backend"]).split("\n")
    .filter(file => path.posix.basename(file) === "pom.xml").map(file => path.posix.dirname(file)).sort((a, b) => b.length - a.length);
  const files = fromSha ? gitOutput(targetDir, ["diff", "--name-only", "--no-renames", fromSha, toSha]).split("\n").filter(Boolean) :
    gitOutput(targetDir, ["ls-tree", "-r", "--name-only", toSha]).split("\n").filter(Boolean);
  const modules = new Set<string>();
  for (const file of files) {
    if (file.startsWith("web/")) modules.add("web");
    else if (file.startsWith("backend/")) {
      const owner = owners.find(dir => file.startsWith(dir + "/"));
      if (owner) modules.add(owner);
    }
  }
  const list = [...modules].sort().slice(0, 200);
  return { backend: files.some(file => file.startsWith("backend/")), web: files.some(file => file.startsWith("web/")), modules: list };
}
