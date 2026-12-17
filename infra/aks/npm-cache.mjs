// Warms or proves an npm cache against unchanged, hash-bound manifests.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const registry = "http://tf4-npm-proxy.transforge4.svc.cluster.local:4873/";
const manifestNames = ["package.json", "package-lock.json"];
const sha256 = file => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Restricts warming to integrity-pinned packages from the npm upstream. */
export function checkLockfile(lock) {
  if (!lock || ![2, 3].includes(lock.lockfileVersion) || !lock.packages || typeof lock.packages !== "object" ||
      Array.isArray(lock.packages) || !Object.hasOwn(lock.packages, ""))
    throw new Error("Expected an npm lockfile with a root package.");
  for (const [packagePath, item] of Object.entries(lock.packages)) {
    if (!packagePath) continue;
    if (!item || item.link || typeof item.resolved !== "string" ||
        !/^https:\/\/registry\.npmjs\.org\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+\/-\/[a-zA-Z0-9_.+%-]+\.tgz$/.test(item.resolved) ||
        typeof item.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity))
      throw new Error("Expected only integrity-pinned npm upstream tarballs.");
  }
}


const allows = (list, value) => {
  if (!Array.isArray(list) || !list.length) return true;
  if (list.includes("!" + value)) return false;
  const named = list.filter(item => !item.startsWith("!"));
  return !named.length || named.includes(value);
};
const version = text => /^v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?/.exec(text.trim());
const triple = text => { const match = version(text); return match && [1, 2, 3].map(index => /^\d+$/.test(match[index] ?? "") ? Number(match[index]) : 0); };
const compare = (left, right) => left.reduce((result, part, index) => result || part - right[index], 0);
const comparator = (text, current) => {
  const match = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(text.trim());
  const base = match && triple(match[2]);
  if (!base || /^[*xX]?$/.test(match[2])) return true;
  switch (match[1]) {
    case "^": return compare(current, base) >= 0 && current[0] === base[0] && (base[0] > 0 || current[1] === base[1]);
    case "~": return compare(current, base) >= 0 && current[0] === base[0] && current[1] === base[1];
    case ">=": return compare(current, base) >= 0;
    case ">": return compare(current, base) > 0;
    case "<=": return compare(current, base) <= 0;
    case "<": return compare(current, base) < 0;
    default: return compare(current, base) === 0;
  }
};
/** Returns whether a lockfile engines.node range admits the running Node; ranges it cannot read are treated as satisfied. */
export const nodeAdmitted = (range, node = process.version) => {
  const current = triple(node);
  if (typeof range !== "string" || !current) return true;
  return range.split("||").some(group => (group.match(/(?:[<>=~^]+\s*)?[^\s<>=~^|]+/g) ?? []).every(item => comparator(item, current)));
};

/** Detects the C library of the running Node on Linux. */
export const runtimeLibc = () => process.platform !== "linux" ? undefined : process.report?.getReport().header.glibcVersionRuntime ? "glibc" : "musl";

/** Lists lockfile packages that apply to this platform but are not installed under the work directory. */
export function missingPlatformPackages(lock, root, platform = { os: process.platform, cpu: process.arch, libc: runtimeLibc(), node: process.version },
  installed = folder => existsSync(path.join(folder, "package.json"))) {
  const missing = [];
  for (const [packagePath, item] of Object.entries(lock.packages)) {
    if (!packagePath || item.link || !allows(item.os, platform.os) || !allows(item.cpu, platform.cpu) ||
        (platform.libc && !allows(item.libc, platform.libc)) || (item.optional && !nodeAdmitted(item.engines?.node, platform.node))) continue;
    if (!installed(path.join(root, packagePath))) missing.push(packagePath.replace(/^.*node_modules\//, "") + "@" + (item.version ?? "unknown"));
  }
  return missing;
}

/** Verifies source hashes before use and proves that npm did not change the staged manifests. */
export function useCache(mode, source, cache, hashes, install = execFileSync, platform = undefined, installed = undefined) {
  if (!["warm", "prove"].includes(mode) || typeof source !== "string" || !path.isAbsolute(cache ?? "") ||
      hashes.length !== manifestNames.length || !hashes.every(hash => /^[a-f0-9]{64}$/.test(hash)))
    throw new Error("Expected warm|prove, a manifest directory, an absolute cache path, and both SHA-256 values.");
  const work = mkdtempSync(path.join(tmpdir(), "tf4-npm-cache-"));
  const check = folder => {
    for (const [index, name] of manifestNames.entries()) {
      if (sha256(path.join(folder, name)) !== hashes[index]) throw new Error(name + " SHA-256 mismatch.");
    }
  };
  try {
    check(source);
    for (const name of manifestNames) copyFileSync(path.join(source, name), path.join(work, name));
    check(work);
    const lock = JSON.parse(readFileSync(path.join(work, "package-lock.json"), "utf8"));
    checkLockfile(lock);
    install("npm", ["ci", "--ignore-scripts", "--no-fund", "--no-audit", "--cache", cache, "--registry", registry,
      "--replace-registry-host=always", ...(mode === "prove" ? ["--offline"] : ["--prefer-offline"])],
    { cwd: work, stdio: ["ignore", "inherit", "inherit"],
      env: mode === "warm" ? { ...process.env, npm_config_loglevel: "verbose", npm_config_fetch_retries: "0" } : process.env });
    check(work);
    check(source);
    const missing = missingPlatformPackages(lock, work, platform, installed);
    if (missing.length) throw new Error("Missing platform packages: " + missing.join(", "));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, source, cache, ...hashes] = process.argv.slice(2);
  useCache(mode, source, cache, hashes);
}
