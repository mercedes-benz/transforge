// Implements the opt-in event bus: low-latency wake-up hints and a durable audit stream beside the authoritative database.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { InMemoryBus } from "./memory.ts";
import type { Envelope, EventData, Subject, SubjectPattern } from "./subjects.ts";

export { dedupeId, subjects, type Envelope, type EventData, type Subject, type SubjectPattern } from "./subjects.ts";

export interface ConsumeOptions { maxDeliver?: number; ackWaitMs?: number }

export interface EventBus {
  publish<S extends Subject>(subject: S, runId: string, data: EventData<S>, dedupeId: string): Promise<void>;
  /** Low-latency, non-durable fan-out to every listener. */
  listen<S extends SubjectPattern>(subject: S, handler: (event: Envelope<S>) => void): () => void;
  /** Durable consumer group: each message reaches one member; a throwing handler is redelivered until maxDeliver, then dropped. */
  consume<S extends SubjectPattern>(subject: S, durable: string, handler: (event: Envelope<S>) => Promise<void>,
    options?: ConsumeOptions): Promise<{ stop(): Promise<void> }>;
  close(): Promise<void>;
}

const retryAfterFailureMs = 30_000;
let shared: Promise<EventBus | undefined> | undefined;
let failedAt = 0;
let warned = false;

/** Returns undefined unless the worker explicitly enables a bus with TF4_ESB=nats|memory. */
export async function configuredBus(env: NodeJS.ProcessEnv = process.env): Promise<EventBus | undefined> {
  if (env.TF4_ESB === "memory") return new InMemoryBus();
  if (env.TF4_ESB !== "nats") return;
  const { connectNats } = await import("./nats.ts");
  return connectNats(env);
}

/** Process-wide bus. A connection failure only logs once and leaves callers on their polling fallback. */
export function sharedBus(env: NodeJS.ProcessEnv = process.env): Promise<EventBus | undefined> {
  if (env.TF4_ESB !== "nats" && env.TF4_ESB !== "memory") return Promise.resolve(undefined);
  if (shared && !(failedAt && Date.now() - failedAt > retryAfterFailureMs)) return shared;
  failedAt = 0;
  const attempt: Promise<EventBus | undefined> = configuredBus(env).catch(error => {
    failedAt = Date.now();
    if (!warned) {
      warned = true;
      console.warn(`Event bus unavailable; falling back to polling: ${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : "unknown error"}`);
    }
    return undefined;
  });
  return shared = attempt;
}

export async function closeSharedBus() {
  const pending = shared;
  shared = undefined;
  await (await pending)?.close();
}
