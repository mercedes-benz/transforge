// Implements deterministic route-group sharding of runtime parity captures and the browser pods that serve them.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { replayDeadlineSeconds, type VerifyNamespace } from "./verify-kind.ts";

/** First path segment of a screen's target path, restricted to [a-z0-9-]. */
export function routeGroup(targetPath: string) {
  const segment = (targetPath.split(/[?#]/)[0] ?? "").split("/").find(part => part.length > 0);
  if (segment === undefined) return "root";
  return segment.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 80) || "other";
}

/** Greedy bin packing of route groups into shards by screen count; ties by group name, then lowest shard. */
export function partitionRouteGroups(screenGroups: readonly string[], parityShards: number) {
  const counts = new Map<string, number>();
  for (const group of screenGroups) counts.set(group, (counts.get(group) ?? 0) + 1);
  const ordered = [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
  const shards = Math.max(1, Math.min(Math.trunc(parityShards) || 1, ordered.length));
  const load = Array.from({ length: shards }, () => 0);
  const shardOf = new Map<string, number>();
  for (const [group, count] of ordered) {
    const index = load.indexOf(Math.min(...load));
    shardOf.set(group, index);
    load[index]! += count;
  }
  return { count: shards, shardOf };
}

/** Runs tasks one at a time in call order. */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task);
    tail = result.catch(() => undefined);
    return result;
  };
}

export const shardJobName = (index: number) => index === 0 ? "runtime-browser" : `runtime-browser-${index}`;

/** Starts the extra browser pods; shard 0 is created by the caller under its existing name. */
export async function startExtraShardPods(cluster: VerifyNamespace, candidateJob: string, browser: string, count: number) {
  return Promise.all(Array.from({ length: count - 1 }, async (_, offset) => {
    const name = shardJobName(offset + 1);
    await cluster.allowJobConnection(name, candidateJob, 8080);
    return cluster.job(name, browser, "exec sleep infinity", {}, { tmp: true, deadlineSeconds: replayDeadlineSeconds });
  }));
}
