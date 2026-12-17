// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import type { DomainGraph } from "./index.ts";
import { partitionDomainEvidence, readDomainPacket } from "./domain-packets.ts";

const boundsSchema = z.strictObject({
  cardBytes: z.int().min(1).max(1999).default(1999),
  contextBytes: z.int().min(8192).max(32_768).default(16_384),
  concurrency: z.int().min(1).max(8).default(4),
});
type SummaryRequest = { text: string; maxOutputTokens: number } &
  ({ phase: "map"; packet: number } | { phase: "reduce"; level: number });
export type DomainSummarizer = (request: SummaryRequest) => Promise<string>;

async function mapBounded<T>(size: number, concurrency: number, action: (index: number) => Promise<T>) {
  const ordered: T[] = new Array(size);
  let next = 0;
  let failed = false;
  const workers = await Promise.allSettled(Array.from({ length: Math.min(size, concurrency) }, async () => {
    while (!failed && next < size) {
      const index = next++;
      try { ordered[index] = await action(index); } catch (error) { failed = true; throw error; }
    }
  }));
  for (const result of workers) if (result.status === "rejected") throw result.reason;
  return ordered;
}

/** Digest-addressed cards and a hierarchical overview; every evidence packet is processed. */
export async function summarizeSubDomains(graph: DomainGraph, summarize: DomainSummarizer,
  settings: Partial<z.infer<typeof boundsSchema>> = {}) {
  const { contextBytes, cardBytes, concurrency } = boundsSchema.parse(settings);
  const packetLimits = { bytes: contextBytes, records: 512 };
  const { manifest, source } = partitionDomainEvidence(graph, packetLimits);
  const complete = async (request: Omit<Extract<SummaryRequest, { phase: "map" }>, "maxOutputTokens"> |
    Omit<Extract<SummaryRequest, { phase: "reduce" }>, "maxOutputTokens">) => {
    if (Buffer.byteLength(request.text) > contextBytes) throw new Error("Sub-domain summary input exceeds its context window.");
    const output = await summarize({ ...request, maxOutputTokens: cardBytes });
    // UTF-8 bytes also bound the token count for byte-level BPE models.
    if (typeof output !== "string" || Buffer.byteLength(output) > cardBytes || !output.trim())
      throw new Error("Invalid sub-domain summary output.");
    return output;
  };
  const cards = await mapBounded(manifest.packets.length, concurrency, async index => {
    const packet = await readDomainPacket(source, manifest, index, packetLimits);
    const summary = await complete({ phase: "map", packet: index, text: JSON.stringify(packet) });
    return { packet: index, digest: manifest.packets[index]!, summary };
  });
  let level = 0;
  let summaries = cards.map(card => card.summary);
  // Length-prefixed payloads avoid JSON escaping expansion and ambiguity.
  const fanIn = Math.floor(contextBytes / (cardBytes + 8));
  while (summaries.length > 1) {
    const previous = summaries;
    level++;
    summaries = await mapBounded(Math.ceil(previous.length / fanIn), concurrency, async index => {
      const group = previous.slice(index * fanIn, (index + 1) * fanIn);
      if (group.length === 1) return group[0]!;
      const text = group.map(summary => `${Buffer.byteLength(summary)}:\n${summary}\n`).join("");
      return complete({ phase: "reduce", level, text });
    });
  }
  return { manifest, cards, overview: summaries[0] };
}
