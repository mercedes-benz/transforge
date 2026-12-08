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

/** Verifies source hashes before use and proves that npm did not change the staged manifests. */
export function useCache(mode, source, cache, hashes, install = execFileSync) {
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
    checkLockfile(JSON.parse(readFileSync(path.join(work, "package-lock.json"), "utf8")));
    install("npm", ["ci", "--ignore-scripts", "--no-fund", "--no-audit", "--cache", cache, "--registry", registry,
      "--replace-registry-host=always", ...(mode === "prove" ? ["--offline"] : ["--prefer-offline"])],
    { cwd: work, stdio: ["ignore", "inherit", "inherit"],
      env: mode === "warm" ? { ...process.env, npm_config_loglevel: "verbose", npm_config_fetch_retries: "0" } : process.env });
    check(work);
    check(source);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, source, cache, ...hashes] = process.argv.slice(2);
  useCache(mode, source, cache, hashes);
}
