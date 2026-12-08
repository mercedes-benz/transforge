// Implements npm cache.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { ls } from "cacache";

const tarball = /^(?:https?:\/\/[^/\s?#]+)\/((?:@[a-z0-9_.-]+\/)?([a-z0-9_][a-z0-9_.-]*))\/-\/\2-(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?)\.tgz$/;

function coordinate(url: string) {
  const match = tarball.exec(url);
  return match ? { name: match[1]!, version: match[3]! } : undefined;
}

/** Returns npm Tarball Versions. */
export function npmTarballVersions(keys: string) {
  const prefix = "make-fetch-happen:request-cache:";
  const packages = new Map<string, Set<string>>();
  for (const key of keys.split(/\r?\n/)) {
    const item = key.startsWith(prefix) && coordinate(key.slice(prefix.length));
    if (!item) continue;
    const versions = packages.get(item.name) ?? new Set<string>();
    versions.add(item.version);
    packages.set(item.name, versions);
  }
  return packages;
}

async function cachedPackages(cache: string) {
  const entries = await ls(path.join(cache, "_cacache"))
    .catch(() => { throw new Error("The npm offline dependency cache could not be read."); });
  return npmTarballVersions(Object.keys(entries).join("\n"));
}

/** Returns npm Cache Catalog. */
export async function npmCacheCatalog(cache: string) {
  const packages = await cachedPackages(cache);
  return [...packages.keys()].sort().map(name => `${name}: ${[...packages.get(name)!].sort().join(", ")}`).join("\n");
}

/** Returns npm Offline Miss. */
export async function npmOfflineMiss(log: string, cache?: string) {
  if (!/\bENOTCACHED\b/.test(log)) return;
  for (const match of log.matchAll(/\brequest to (\S+) failed: cache mode is 'only-if-cached'/g)) {
    const item = coordinate(match[1]!);
    if (!item) continue;
    const versions = cache && await cachedPackages(cache).catch(() => undefined);
    const cached = versions ? [...versions.get(item.name) ?? []].sort() : [];
    return `npm offline cache is missing ${item.name}@${item.version}.` +
      (cached.length ? ` Cached versions of this package: ${cached.join(", ")}.` : "");
  }
}
