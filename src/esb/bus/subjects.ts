// Implements the event bus subjects and strict payload schemas.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { z } from "zod";

export const subjects = ["slice.dispatch.domain", "slice.dispatch.ui", "slice.done", "gate.verify", "parity.diff", "repair.dispatch"] as const;
export type Subject = typeof subjects[number];
export type SubjectPattern = Subject | "slice.dispatch.*";
export const maxEventBytes = 64 * 1024;

const hex = (length: number) => z.string().regex(new RegExp(`^[a-f0-9]{${length}}$`));
const dnsLabel = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const relativeName = z.string().min(1).max(500);
const routeGroup = z.string().min(1).max(80);
const candidateSha = hex(40);
const sliceDispatch = z.strictObject({ sliceId: hex(64), index: z.int().min(1), lane: z.enum(["domain", "ui"]), contextSha256: hex(64).optional() });

export const payloadSchemas = {
  "slice.dispatch.domain": sliceDispatch,
  "slice.dispatch.ui": sliceDispatch,
  "slice.done": z.strictObject({
    agentRun: z.strictObject({ name: dnsLabel, namespace: dnsLabel }),
    phase: z.enum(["Succeeded", "Failed"]),
    sliceIndex: z.int().min(0).optional(),
  }),
  "gate.verify": z.strictObject({
    candidateSha, round: z.int().min(0),
    changed: z.strictObject({ backend: z.boolean(), web: z.boolean(), modules: z.array(relativeName).max(200) }),
  }),
  "parity.diff": z.strictObject({
    candidateSha, shard: z.strictObject({ index: z.int().min(0), count: z.int().min(1).max(16) }),
    routeGroup, passed: z.boolean(), mismatches: z.int().min(0), diffSha256: z.array(hex(64)).max(400),
  }),
  "repair.dispatch": z.strictObject({
    candidateSha, round: z.int().min(0), routeGroup,
    screens: z.array(relativeName).max(200), files: z.array(relativeName).max(400),
  }),
} satisfies Record<Subject, z.ZodType>;

export type EventData<S extends Subject> = z.infer<typeof payloadSchemas[S]>;
type Concrete<P extends SubjectPattern> = P extends "slice.dispatch.*" ? "slice.dispatch.domain" | "slice.dispatch.ui" : P;
export type Envelope<P extends SubjectPattern = Subject> = {
  [S in Concrete<P>]: { subject: S; v: 1; id: string; runId: string; at: string; data: EventData<S> };
}[Concrete<P>];

const wire = z.strictObject({
  v: z.literal(1), id: hex(64), runId: z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/), at: z.iso.datetime(), data: z.unknown(),
});
const prefixPattern = /^[a-z][a-z0-9-]{0,30}(?:\.[a-z0-9-]{1,30})?$/;

export function subjectPrefix(env: NodeJS.ProcessEnv = process.env) {
  const prefix = env.TF4_ESB_SUBJECT_PREFIX ?? "tf4";
  if (!prefixPattern.test(prefix)) throw new Error("TF4_ESB_SUBJECT_PREFIX is invalid.");
  return prefix;
}

export const dedupeId = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export const matchesSubject = (pattern: SubjectPattern, subject: Subject) =>
  pattern === "slice.dispatch.*" ? subject.startsWith("slice.dispatch.") : pattern === subject;

const isSubject = (value: string): value is Subject => (subjects as readonly string[]).includes(value);

export function encodeEvent<S extends Subject>(subject: S, runId: string, data: EventData<S>, id: string, now = new Date()) {
  const envelope = wire.parse({ v: 1, id, runId, at: now.toISOString(), data });
  payloadSchemas[subject].parse(envelope.data);
  const bytes = new TextEncoder().encode(JSON.stringify(envelope));
  if (bytes.byteLength > maxEventBytes) throw new Error("Event payload exceeds the size limit.");
  return bytes;
}

/** Returns undefined for anything that is not a valid event, so receivers never throw on hostile or stale input. */
export function decodeEvent(subject: string, bytes: Uint8Array): Envelope | undefined {
  if (!isSubject(subject) || bytes.byteLength > maxEventBytes) return;
  try {
    const parsed = wire.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success) return;
    const data = payloadSchemas[subject].safeParse(parsed.data.data);
    if (!data.success) return;
    return { ...parsed.data, subject, data: data.data } as Envelope;
  } catch { return; }
}
