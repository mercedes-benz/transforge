// Implements legacy unit.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import type { Esb } from "../esb/index.ts";
import { runQueue } from "../esb/run-queue.ts";
import { unfencedWriter, type WriterAdmission } from "../esb/takeover-fence.ts";
import { writeJson } from "./fsutil.ts";
import type { LegacyPlanNode, planLegacyInventory } from "./legacy-plan.ts";

type Unit = ReturnType<typeof planLegacyInventory>["units"][number];
type Citation = LegacyInventory["nodes"][number]["citations"][number];
type Input = { runId: string; unit: Unit; citations: Citation[]; maxContextTokens: number };
const concurrentUnits = 16;

export async function citedContext(source: string, citations: readonly Citation[], maxContextTokens: number,
  receive?: (packet: { path: string; line: number; text: string }[]) => void,
  cache?: { root?: string; excerpts: Map<string, string[]> }) {
  const checkout = cache ? (cache.root ??= await realpath(source)) : await realpath(source);
  const excerpts = cache?.excerpts ?? new Map<string, string[]>();
  const packets: { path: string; line: number; text: string }[][] = [];
  let packet: typeof packets[number] = [];
  let bytes = 2;
  for (const citation of citations) {
    let lines = excerpts.get(citation.path);
    if (!lines) {
      const candidate = path.resolve(checkout, citation.path);
      if (!candidate.startsWith(checkout + path.sep) || await realpath(candidate) !== candidate)
        throw new Error("Citation is outside the source checkout.");
      const info = await stat(candidate);
      if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error("Unsupported cited source.");
      const buffer = await readFile(candidate);
      let decoded: string;
      try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
      catch { decoded = new TextDecoder("shift_jis").decode(buffer); }
      lines = decoded.split("\n");
      excerpts.set(citation.path, lines);
    }
    const line = lines[citation.line - 1];
    if (line === undefined) throw new Error("Citation line is missing.");
    const entry = { ...citation, text: line };
    const entryBytes = Buffer.byteLength(JSON.stringify(entry));
    if (entryBytes + 2 > maxContextTokens) throw new Error("One cited line exceeds the context budget.");
    if (bytes + entryBytes + Number(packet.length > 0) > maxContextTokens) {
      packets.push(packet);
      packet = [];
      bytes = 2;
    }
    bytes += entryBytes + Number(packet.length > 0);
    packet.push(entry);
  }
  if (packet.length) packets.push(packet);
  return { filesRead: excerpts.size, packets: packets.map(packet => {
    receive?.(packet);
    const encoded = JSON.stringify(packet);
    return { citations: packet.map(({ path, line }) => ({ path, line })), estimatedTokens: Buffer.byteLength(encoded),
      sha256: createHash("sha256").update(encoded).digest("hex") };
  }) };
}

const contextReceipt = z.object({
  id: z.string(), status: z.literal("context-ready"), maxContextTokens: z.number().int().min(1).max(16_000),
  packets: z.array(z.object({ citations: z.array(z.object({ path: z.string(), line: z.number().int().positive() })),
    sha256: z.string() })).min(1),
});

/** Returns draft Context. */
export async function draftContext(runDir: string, ordinal: number, unit: string,
  cache?: { root?: string; excerpts: Map<string, string[]> }) {
  const receipt = contextReceipt.parse(JSON.parse(await readFile(path.join(runDir, "inventory", "units", `${ordinal}.json`), "utf8")));
  if (receipt.id !== unit) throw new Error("Wrong unit context receipt.");
  const contents: { path: string; line: number; text: string }[][] = [];
  const verified = await citedContext(path.join(runDir, "source"), receipt.packets.flatMap(packet => packet.citations),
    receipt.maxContextTokens, packet => contents.push(packet), cache);
  if (verified.packets.length !== receipt.packets.length || verified.packets.some((packet, i) => packet.sha256 !== receipt.packets[i]?.sha256))
    throw new Error("Source context does not match the frozen unit receipt.");
  return contents;
}

/** Register Legacy Unit Workflow. */
export function registerLegacyUnitWorkflow(esb: Esb, runsRoot: () => string, admit: WriterAdmission = unfencedWriter) {
  return esb.register("tf4.legacy-context-unit", async ({ runId, unit, citations, maxContextTokens }: Input) =>
    esb.step("verify-cited-context", () => admit(runId, "verify-cited-context", async () => {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(runId) ||
          !/^[a-z-]+:[0-9a-f]{64}$/.test(unit.id) ||
          !Number.isInteger(maxContextTokens) || maxContextTokens < 1 || maxContextTokens > 16_000)
        throw new Error("Invalid work-unit identity or context limit.");
      const run = path.join(runsRoot(), runId);
      if (await realpath(run) !== path.resolve(run) || await realpath(path.join(run, "source")) !== path.resolve(run, "source"))
        throw new Error("Unexpected work-unit source location.");
      const totalFiles = new Set(citations.map(citation => citation.path)).size;
      try {
        if (!citations.length) throw new Error("No cited source.");
        return { id: unit.id, status: "context-ready" as const, maxContextTokens, totalFiles,
          ...await citedContext(path.join(run, "source"), citations, maxContextTokens) };
      } catch {
        return { id: unit.id, status: "context-blocked" as const, maxContextTokens, totalFiles };
      }
    })));
}

/** Returns dispatch Legacy Units. */
export async function dispatchLegacyUnits(esb: Esb, workflow: ReturnType<typeof registerLegacyUnitWorkflow>,
  runId: string, runDir: string, units: readonly Unit[], nodes: readonly LegacyPlanNode[], maxContextTokens: number,
  admit: WriterAdmission = unfencedWriter, dispatch: WriterAdmission = unfencedWriter) {
  const citations = new Map(nodes.map(node => [node.id, node.citations]));
  let contextReady = 0;
  for (let offset = 0; offset < units.length; offset += concurrentUnits) {
    const batch = units.slice(offset, offset + concurrentUnits);
    const children = await dispatch(runId, `dispatch:context:${offset}`, async () => (await Promise.allSettled(batch.map((unit, index) => {
      const related = [unit.id, ...unit.dependsOn].flatMap(id => citations.get(id) ?? []);
      const distinct = [...new Map(related.map(citation => [JSON.stringify(citation), citation])).values()];
      const childId = `${runId}-context-${offset + index + 1}`;
      return esb.start(workflow, childId, { runId, unit, citations: distinct, maxContextTokens }, runQueue);
    }))).map(child => {
      if (child.status === "rejected") throw child.reason;
      return child.value;
    }));
    const results = await Promise.all(children.map(async child => ({ workflowId: child.id, ...await child.result() })));
    await esb.step("record-context-receipts", () => admit(runId, "record-context-receipts", () => Promise.all(results.map((result, index) =>
      writeJson(path.join(runDir, "inventory", "units", `${offset + index + 1}.json`), result)))));
    contextReady += results.filter(result => result.status === "context-ready").length;
  }
  return contextReady;
}
