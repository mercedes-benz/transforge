// Implements event-driven waits that fall back to a plain sleep without a bus.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Envelope, EventBus, SubjectPattern } from "./index.ts";

export type WakeResult = "event" | "timeout" | "aborted";
interface Waiter { match: (event: Envelope) => boolean; wake(): void }

const listeners = new WeakMap<EventBus, Map<SubjectPattern, Set<Waiter>>>();

function waiters(bus: EventBus, subject: SubjectPattern) {
  let bySubject = listeners.get(bus);
  if (!bySubject) listeners.set(bus, bySubject = new Map());
  let set = bySubject.get(subject);
  if (!set) {
    const created = set = new Set<Waiter>();
    bySubject.set(subject, created);
    bus.listen(subject, event => { for (const waiter of [...created]) if (waiter.match(event as Envelope)) waiter.wake(); });
  }
  return set;
}

/** Interval at which a waiter re-reads authoritative state when a bus is present. */
export function reconcileMs(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.TF4_ESB_RECONCILE_MS);
  return Number.isInteger(value) && value >= 1_000 && value <= 60_000 ? value : 5_000;
}

/** Waits for a matching event or the fallback interval; without a bus this is exactly a sleep. */
export function waitForEvent<S extends SubjectPattern>(bus: EventBus | undefined, subject: S | readonly S[],
  match: (event: Envelope<S>) => boolean, fallbackMs: number, signal?: AbortSignal, options: { unref?: boolean } = {}): Promise<WakeResult> {
  if (signal?.aborted) return Promise.resolve("aborted");
  return new Promise(resolve => {
    const joined: Set<Waiter>[] = [];
    const finish = (result: WakeResult) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      for (const set of joined) set.delete(waiter);
      resolve(result);
    };
    const onAbort = () => finish("aborted");
    const waiter: Waiter = { match: match as Waiter["match"], wake: () => finish("event") };
    const timer = setTimeout(() => finish("timeout"), fallbackMs);
    if (options.unref) timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
    if (bus) for (const name of Array.isArray(subject) ? subject : [subject as S]) {
      const set = waiters(bus, name);
      set.add(waiter);
      joined.push(set);
    }
  });
}
