// Implements the AgentRun completion watcher that publishes slice.done wake-up hints.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { spawn as spawnProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { dedupeId, sharedBus, type EventBus } from "../esb/bus/index.ts";
import { agentNamespace, kubectlContext } from "./crossplane.ts";

export interface WatchProcess {
  stdout: Readable | null;
  once(event: "exit" | "error", listener: () => void): unknown;
  kill(): unknown;
}
export type SpawnWatch = (command: string, args: string[]) => WatchProcess;
export interface AgentRunWatchOptions {
  namespace?: string;
  context?: string[];
  spawn?: SpawnWatch;
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const minBackoffMs = 1_000, maxBackoffMs = 30_000, maxRemembered = 4_096;
const row = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\t([0-9a-f-]{36})\t(Succeeded|Failed)$/;
const defaultSpawn: SpawnWatch = (command, args) => spawnProcess(command, args, { stdio: ["ignore", "pipe", "ignore"] });
const defaultDelay = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }).then(() => {}, () => {});

export function startAgentRunWatch(bus: EventBus, options: AgentRunWatchOptions = {}) {
  const namespace = options.namespace ?? agentNamespace();
  const args = [...(options.context ?? kubectlContext()), "get", "agentruns.tf4.transforge.io", "-n", namespace, "--watch",
    "-o", `jsonpath={.metadata.name}{"\\t"}{.metadata.uid}{"\\t"}{.status.phase}{"\\n"}`];
  const spawn = options.spawn ?? defaultSpawn, delay = options.delay ?? defaultDelay;
  const stopped = new AbortController();
  const published = new Set<string>();
  let current: WatchProcess | undefined;

  const watchOnce = async () => {
    let sawLine = false;
    const child = current = spawn("kubectl", args);
    const exited = new Promise<void>(resolve => { child.once("exit", resolve); child.once("error", resolve); });
    if (child.stdout) for await (const line of createInterface({ input: child.stdout })) {
      sawLine = true;
      const [, name, uid, phase] = row.exec(line.trim()) ?? [];
      if (!name || !uid || (phase !== "Succeeded" && phase !== "Failed")) continue;
      const key = `${uid}:${phase}`;
      if (published.has(key)) continue;
      if (published.size >= maxRemembered) published.clear();
      published.add(key);
      await bus.publish("slice.done", name, { agentRun: { name, namespace }, phase }, dedupeId(uid, phase))
        .catch(() => published.delete(key));
    }
    await exited;
    return sawLine;
  };

  const loop = (async () => {
    let backoff = minBackoffMs;
    while (!stopped.signal.aborted) {
      const sawLine = await watchOnce().catch(() => false);
      if (stopped.signal.aborted) break;
      if (sawLine) backoff = minBackoffMs;
      await delay(backoff, stopped.signal);
      backoff = Math.min(backoff * 2, maxBackoffMs);
    }
  })();

  return { async stop() { stopped.abort(); current?.kill(); await loop; } };
}

/** Starts the watcher only on a worker whose bus is enabled and that opted in with TF4_ESB_AGENTRUN_WATCH=1. */
export async function startConfiguredAgentRunWatch(env = process.env, options?: AgentRunWatchOptions) {
  if (env.TF4_ESB_AGENTRUN_WATCH !== "1") return;
  const bus = await sharedBus(env);
  return bus ? startAgentRunWatch(bus, options) : undefined;
}
