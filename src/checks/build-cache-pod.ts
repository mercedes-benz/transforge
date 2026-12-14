// Implements moving cached build outputs into and out of a candidate build pod.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { BuildCache, cacheKeys, buildCacheSettings, maxEntryBytes, type CacheKind, type CacheReceipt } from "./build-cache.ts";
import type { VerifyNamespace } from "./verify-kind.ts";

const entries: Record<CacheKind, string[]> = {
  web: ["source/web/dist", "npm.json"],
  backend: ["--exclude=source/backend/target/classes/static", "source/backend/target/classes", "source/backend/target/maven-status"],
};
const kinds: CacheKind[] = ["web", "backend"];

export interface BuildCachePlan {
  store: BuildCache; keys: ReturnType<typeof cacheKeys>; hits: Partial<Record<CacheKind, Buffer>>;
}

/** Reads verified entries for the candidate's exact inputs before the build pod is created. */
export async function planBuildCache(project: string, keys: ReturnType<typeof cacheKeys>, env = process.env): Promise<BuildCachePlan | undefined> {
  const { dir } = buildCacheSettings(env);
  if (!dir) return;
  const store = new BuildCache(dir, project), hits: BuildCachePlan["hits"] = {};
  for (const kind of kinds) if (keys[kind]) hits[kind] = await store.read(kind, keys[kind]);
  return { store, keys, hits };
}

export const reuseEnvironment = (plan?: BuildCachePlan) => ({
  ...(plan?.hits.web && { TF4_WEB_REUSE: "1" }), ...(plan?.hits.backend && { TF4_BACKEND_REUSE: "1" }),
});

export async function restoreHits(cluster: VerifyNamespace, pod: string, plan?: BuildCachePlan) {
  for (const kind of kinds) if (plan?.hits[kind])
    await cluster.exec(pod, ["tar", "-xf", "-", "--no-same-owner", "-C", "/work"], plan.hits[kind]);
}

/** Only called after a passing build; storing is best effort and never changes the verdict. */
export async function storeBuilt(cluster: VerifyNamespace, pod: string, plan?: BuildCachePlan): Promise<CacheReceipt | undefined> {
  if (!plan) return;
  const receipt: CacheReceipt = { web: "off", backend: "off" };
  for (const kind of kinds) {
    const key = plan.keys[kind];
    if (!key) continue;
    receipt[kind] = plan.hits[kind] ? "hit" : "miss";
    receipt[`${kind}Key`] = key;
    if (plan.hits[kind]) continue;
    try {
      const data = await cluster.exec(pod, ["tar", "-cf", "-", "-C", "/work", ...entries[kind]], undefined, maxEntryBytes[kind]);
      await plan.store.write(kind, key, data);
    } catch { /* a missing or oversized output is simply not cached */ }
  }
  return receipt;
}

/** The read-only dependency share must really be mounted; otherwise the build fails closed. */
export async function cacheMountReady(cluster: VerifyNamespace, pod: string, directories: string[]) {
  return cluster.exec(pod, ["sh", "-c", 'for d in "$@"; do test -d "$d" || exit 1; done', "tf4", ...directories]).then(() => true, () => false);
}
