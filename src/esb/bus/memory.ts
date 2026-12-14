// Implements the in-process event bus used by tests and single-process development.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { ConsumeOptions, EventBus } from "./index.ts";
import { decodeEvent, encodeEvent, matchesSubject, type Envelope, type EventData, type Subject, type SubjectPattern } from "./subjects.ts";

const dedupeWindowMs = 120_000;
const redeliveryDelayMs = (attempt: number) => Math.min(25 * 2 ** (attempt - 1), 1_000);

interface Member { busy: boolean; handler: (event: Envelope) => Promise<void> }
interface Group { pattern: SubjectPattern; maxDeliver: number; members: Member[]; queue: { event: Envelope; attempts: number }[]; next: number }

export class InMemoryBus implements EventBus {
  private readonly seen = new Map<string, number>();
  private readonly listeners = new Set<{ pattern: SubjectPattern; handler: (event: Envelope) => void }>();
  private readonly groups = new Map<string, Group>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private closed = false;

  async publish<S extends Subject>(subject: S, runId: string, data: EventData<S>, dedupeId: string) {
    if (this.closed) throw new Error("The event bus is closed.");
    const bytes = encodeEvent(subject, runId, data, dedupeId);
    const now = Date.now();
    for (const [id, at] of this.seen) if (now - at > dedupeWindowMs) this.seen.delete(id);
    if (this.seen.has(dedupeId)) return;
    this.seen.set(dedupeId, now);
    const event = decodeEvent(subject, bytes)!;
    const later = setTimeout(() => {
      this.timers.delete(later);
      for (const listener of this.listeners) if (matchesSubject(listener.pattern, subject)) {
        try { listener.handler(event); } catch { /* receivers never break the bus */ }
      }
      for (const group of this.groups.values()) if (matchesSubject(group.pattern, subject)) {
        group.queue.push({ event, attempts: 0 });
        this.pump(group);
      }
    }, 0);
    this.timers.add(later);
  }

  listen<S extends SubjectPattern>(subject: S, handler: (event: Envelope<S>) => void) {
    const entry = { pattern: subject as SubjectPattern, handler: handler as (event: Envelope) => void };
    this.listeners.add(entry);
    return () => { this.listeners.delete(entry); };
  }

  async consume<S extends SubjectPattern>(subject: S, durable: string, handler: (event: Envelope<S>) => Promise<void>, options: ConsumeOptions = {}) {
    let group = this.groups.get(durable);
    if (!group) this.groups.set(durable, group = { pattern: subject, maxDeliver: options.maxDeliver ?? 5, members: [], queue: [], next: 0 });
    const member: Member = { busy: false, handler: handler as (event: Envelope) => Promise<void> };
    group.members.push(member);
    this.pump(group);
    const owner = group;
    return { stop: async () => { owner.members = owner.members.filter(entry => entry !== member); } };
  }

  async close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
    this.groups.clear();
  }

  private pump(group: Group) {
    while (group.queue.length && !this.closed) {
      const count = group.members.length;
      const index = Array.from({ length: count }, (_, offset) => (group.next + offset) % count).find(i => !group.members[i]!.busy);
      if (index === undefined) return;
      group.next = index + 1;
      const member = group.members[index]!, job = group.queue.shift()!;
      member.busy = true;
      void member.handler(job.event).then(() => {}, () => {
        job.attempts++;
        if (job.attempts >= group.maxDeliver) return;
        const retry = setTimeout(() => { this.timers.delete(retry); group.queue.push(job); this.pump(group); }, redeliveryDelayMs(job.attempts));
        this.timers.add(retry);
      }).finally(() => { member.busy = false; this.pump(group); });
    }
  }
}
