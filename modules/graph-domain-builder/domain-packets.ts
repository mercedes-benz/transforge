// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { graphSchema, type DomainGraph } from "./index.ts";

const maxBytes = 65_536;
const maxRecords = 512;
const maxPackets = 35_000;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const graph = graphSchema.shape;
const record = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("node"), node: graph.nodes.element.strict() }),
  z.strictObject({ kind: z.literal("link"), link: graph.links.element.strict() }),
]);
const packet = z.strictObject({ version: z.literal(1), index: z.number().int().min(0).max(maxPackets - 1),
  records: z.array(record).min(1).max(maxRecords) });
const limitsSchema = z.strictObject({ bytes: z.number().int().min(256).max(maxBytes),
  records: z.number().int().min(1).max(maxRecords) });
type Packet = z.infer<typeof packet>;
type Limits = z.infer<typeof limitsSchema>;
type Manifest = { version: 1; packets: readonly string[]; nodes: number; links: number };

export interface DomainPacketSource {
  read(index: number, maxBytes: number): Promise<Uint8Array | undefined>;
}

/** Assign each node and outgoing edge exactly once, without dropping cross-packet edges. */
export function partitionDomainEvidence(input: DomainGraph, limits: Limits) {
  const bounds = limitsSchema.parse(limits);
  const { nodes, links } = graphSchema.parse(input);
  const byOrigin = new Map<string, DomainGraph["links"]>();
  for (const link of links) {
    let outgoing = byOrigin.get(link.from);
    if (!outgoing) byOrigin.set(link.from, outgoing = []);
    outgoing.push(link);
  }
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const packets: Packet[] = [];
  let active: Packet = { version: 1, index: 0, records: [] };
  let size = bytes(active);
  const flush = () => {
    packets.push(active);
    active = { version: 1, index: packets.length, records: [] };
    size = bytes(active);
  };
  const add = (item: Packet["records"][number]) => {
    const itemBytes = bytes(item);
    if (active.records.length && (active.records.length === bounds.records || size + itemBytes + 1 > bounds.bytes)) flush();
    size += itemBytes + Number(active.records.length > 0);
    if (size > bounds.bytes) throw new Error("An evidence record exceeds the packet byte limit.");
    active.records.push(item);
  };
  for (const node of nodes.sort((a, b) => compare(a.id, b.id))) {
    add({ kind: "node", node });
    for (const link of (byOrigin.get(node.id) ?? []).sort((a, b) => compare(a.to, b.to) || compare(a.label, b.label)))
      add({ kind: "link", link });
  }
  if (active.records.length) flush();
  const serialized = packets.map(item => JSON.stringify(item));
  const manifest: Manifest = { version: 1, packets: serialized.map(digest), nodes: nodes.length, links: links.length };
  const source: DomainPacketSource = { async read(index, limit) {
    const data = serialized[index];
    if (data === undefined) return;
    if (Buffer.byteLength(data, "utf8") > limit) throw new Error("Packet exceeds the requested context limit.");
    return Buffer.from(data);
  } };
  return { manifest, source };
}

/** Read one integrity-checked packet within the caller's context allowance. */
export async function readDomainPacket(source: DomainPacketSource, manifest: Manifest, index: number, limits: Limits) {
  const bounds = limitsSchema.parse(limits);
  if (manifest.version !== 1 || manifest.packets.length > maxPackets ||
      !Number.isInteger(index) || index < 0 || index >= manifest.packets.length) throw new Error("Unknown evidence packet.");
  const data = await source.read(index, bounds.bytes);
  if (!data || data.length > bounds.bytes) throw new Error("Missing or oversized evidence packet.");
  if (digest(data) !== manifest.packets[index]) throw new Error("Evidence packet failed validation.");
  const decoded = packet.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)));
  if (decoded.index !== index || decoded.records.length > bounds.records)
    throw new Error("Evidence packet failed validation.");
  return decoded;
}
