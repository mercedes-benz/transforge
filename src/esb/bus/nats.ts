// Implements the NATS JetStream event bus.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync, statSync } from "node:fs";
import { connect, credsAuthenticator, nkeyAuthenticator, type NatsConnection } from "@nats-io/transport-node";
import { AckPolicy, DeliverPolicy, DiscardPolicy, RetentionPolicy, StorageType, jetstream, jetstreamManager,
  type JetStreamClient, type JetStreamManager, type JsMsg } from "@nats-io/jetstream";
import type { ConsumeOptions, EventBus } from "./index.ts";
import { decodeEvent, encodeEvent, subjectPrefix, subjects, type Envelope, type EventData, type Subject, type SubjectPattern } from "./subjects.ts";

const nanos = (ms: number) => ms * 1_000_000;
const loopback = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const durablePattern = /^[a-zA-Z0-9_-]{1,64}$/;
const maxCredsBytes = 64 * 1024;
const maxSeedBytes = 4 * 1024;

export interface NatsSettings { url: string; prefix: string; replicas: number; credsFile?: string; nkeySeedFile?: string; caFile?: string }

export function natsSettings(env: NodeJS.ProcessEnv = process.env): NatsSettings {
  const raw = env.TF4_NATS_URL ?? "nats://127.0.0.1:4222";
  const url = URL.parse(raw);
  if (!url || !["nats:", "tls:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash)
    throw new Error("TF4_NATS_URL must be a nats:// or tls:// URL without credentials.");
  const credsFile = env.TF4_NATS_CREDS_FILE || undefined;
  const nkeySeedFile = env.TF4_NATS_NKEY_SEED_FILE || undefined;
  if (credsFile && nkeySeedFile) throw new Error("Set only one of TF4_NATS_CREDS_FILE and TF4_NATS_NKEY_SEED_FILE.");
  if (!credsFile && !nkeySeedFile && !loopback.has(url.hostname))
    throw new Error("TF4_NATS_CREDS_FILE or TF4_NATS_NKEY_SEED_FILE is required for a non-loopback NATS server.");
  const replicas = Number(env.TF4_NATS_REPLICAS ?? 1);
  if (!Number.isInteger(replicas) || replicas < 1 || replicas > 5) throw new Error("TF4_NATS_REPLICAS must be an integer from 1 to 5.");
  return { url: `${url.protocol}//${url.host}`, prefix: subjectPrefix(env), replicas, credsFile, nkeySeedFile, caFile: env.TF4_NATS_CA_FILE || undefined };
}

export const streamName = (prefix: string) => `${prefix.replace(/[^a-z0-9]/g, "_").toUpperCase()}_EVENTS`;
const streamSubjects = (prefix: string) => [...new Set(subjects.map(subject => `${prefix}.${subject.startsWith("slice.dispatch.") ? "slice.dispatch.*" : subject}`))];

function credentials(file: string) {
  if (statSync(file).size > maxCredsBytes) throw new Error("TF4_NATS_CREDS_FILE is too large.");
  return credsAuthenticator(new TextEncoder().encode(readFileSync(file, "utf8")));
}

function nkeySeed(file: string) {
  const { size, mode } = statSync(file);
  if (size > maxSeedBytes) throw new Error("TF4_NATS_NKEY_SEED_FILE is too large.");
  if (mode & 0o007) throw new Error("TF4_NATS_NKEY_SEED_FILE must not be world-readable.");
  return nkeyAuthenticator(new TextEncoder().encode(readFileSync(file, "utf8").trim()));
}

export async function connectNats(env: NodeJS.ProcessEnv = process.env): Promise<EventBus> {
  const settings = natsSettings(env);
  const connection = await connect({ servers: settings.url, name: "tf4-esb", timeout: 5_000, maxReconnectAttempts: -1,
    ...(settings.credsFile && { authenticator: credentials(settings.credsFile) }),
    ...(settings.nkeySeedFile && { authenticator: nkeySeed(settings.nkeySeedFile) }),
    ...(settings.caFile && { tls: { caFile: settings.caFile } }) });
  if (env.TF4_NATS_LISTEN_ONLY === "1") return new NatsJetStreamBus(connection, undefined, undefined, settings);
  try {
    const manager = await jetstreamManager(connection);
    await ensureStream(manager, settings);
    return new NatsJetStreamBus(connection, manager, jetstream(connection), settings);
  } catch (error) { await connection.close(); throw error; }
}

async function ensureStream(manager: JetStreamManager, settings: NatsSettings) {
  const name = streamName(settings.prefix);
  const config = { name, subjects: streamSubjects(settings.prefix), storage: StorageType.File, retention: RetentionPolicy.Limits,
    discard: DiscardPolicy.Old, max_age: nanos(24 * 3_600_000), duplicate_window: nanos(120_000), num_replicas: settings.replicas };
  const existing = await manager.streams.info(name).then(info => info, () => undefined);
  if (existing) await manager.streams.update(name, config);
  else await manager.streams.add(config);
}

export class NatsJetStreamBus implements EventBus {
  constructor(private readonly connection: NatsConnection, private readonly manager: JetStreamManager | undefined,
    private readonly client: JetStreamClient | undefined, private readonly settings: NatsSettings) {}

  private jetstream() {
    if (!this.manager || !this.client) throw new Error("This event bus connection is listen-only.");
    return { manager: this.manager, client: this.client };
  }

  private subject(subject: SubjectPattern) { return `${this.settings.prefix}.${subject}`; }

  async publish<S extends Subject>(subject: S, runId: string, data: EventData<S>, dedupeId: string) {
    await this.jetstream().client.publish(this.subject(subject), encodeEvent(subject, runId, data, dedupeId), { msgID: dedupeId });
  }

  listen<S extends SubjectPattern>(subject: S, handler: (event: Envelope<S>) => void) {
    const subscription = this.connection.subscribe(this.subject(subject), { callback: (error, message) => {
      const event = error ? undefined : decodeEvent(message.subject.slice(this.settings.prefix.length + 1), message.data);
      if (!event) return;
      try { handler(event as Envelope<S>); } catch { /* receivers never break the bus */ }
    } });
    return () => subscription.unsubscribe();
  }

  async consume<S extends SubjectPattern>(subject: S, durable: string, handler: (event: Envelope<S>) => Promise<void>, options: ConsumeOptions = {}) {
    if (!durablePattern.test(durable)) throw new Error("Invalid durable consumer name.");
    const { manager, client } = this.jetstream();
    const maxDeliver = options.maxDeliver ?? 5, name = streamName(this.settings.prefix);
    const config = { durable_name: durable, ack_policy: AckPolicy.Explicit, deliver_policy: DeliverPolicy.New,
      filter_subject: this.subject(subject), ack_wait: nanos(options.ackWaitMs ?? 30_000), max_deliver: maxDeliver };
    await manager.consumers.add(name, config).catch(() =>
      manager.consumers.update(name, durable, { ack_wait: config.ack_wait, max_deliver: config.max_deliver }));
    const messages = await (await client.consumers.get(name, durable)).consume({ max_messages: 1 });
    const loop = (async () => {
      for await (const message of messages) await this.dispatch(message, handler as (event: Envelope) => Promise<void>, maxDeliver);
    })().catch(() => {});
    return { stop: async () => { await messages.close(); await loop; } };
  }

  private async dispatch(message: JsMsg, handler: (event: Envelope) => Promise<void>, maxDeliver: number) {
    const event = decodeEvent(message.subject.slice(this.settings.prefix.length + 1), message.data);
    if (!event) return void message.term("invalid event");
    try {
      await handler(event);
      message.ack();
    } catch {
      const attempt = message.info.deliveryCount;
      if (attempt >= maxDeliver) message.term("handler failed");
      else message.nak(Math.min(250 * 2 ** (attempt - 1), 30_000));
    }
  }

  async close() { await this.connection.drain().catch(() => this.connection.close()); }
}
