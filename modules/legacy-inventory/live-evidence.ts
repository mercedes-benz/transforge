// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const column = z.strictObject({ name, type: z.enum(["boolean", "integer", "decimal", "text", "timestamp", "binary", "other"]),
  nullable: z.boolean() });
const table = z.strictObject({ name, columns: z.array(column).min(1).max(100) });
const trace = z.strictObject({ sequence: z.number().int().positive(),
  operation: z.enum(["read", "create", "update", "delete", "navigate"]), table: name.optional(),
  status: z.number().int().min(100).max(599), result: z.enum(["observed", "not-observed"]) });
const exportedEvidence = z.strictObject({
  version: z.literal(1), origin: z.literal("synthetic-export"),
  schema: z.array(table).min(1).max(500), traces: z.array(trace).min(1).max(5000),
}).superRefine(({ schema, traces }, ctx) => {
  const tables = new Set(schema.map(table => table.name));
  if (tables.size !== schema.length || schema.some(table => new Set(table.columns.map(column => column.name)).size !== table.columns.length) ||
      traces.some((trace, i) => trace.sequence !== i + 1 || (trace.table && !tables.has(trace.table))))
    ctx.addIssue({ code: "custom", message: "Inconsistent synthetic evidence references." });
});

export interface LiveEvidenceSource {
  read(): Promise<Uint8Array>;
}

export const maxLiveEvidenceBytes = 2_000_000;

/** Reads only an operator-selected regular local export; it cannot fetch remote evidence. */
export function localLiveEvidence(file: string): LiveEvidenceSource {
  return { async read() {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) throw new Error("Expected a regular synthetic evidence file.");
      const bytes = Buffer.alloc(maxLiveEvidenceBytes + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return bytes.subarray(0, offset);
    } finally { await handle.close(); }
  } };
}

export async function importLiveEvidence(source: LiveEvidenceSource) {
  const bytes = Buffer.from(await source.read());
  if (!bytes.length || bytes.length > maxLiveEvidenceBytes) throw new Error("Synthetic evidence exceeds its size limit.");
  let decoded: unknown;
  try { decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("Invalid synthetic evidence export."); }
  const parsed = exportedEvidence.safeParse(decoded);
  if (!parsed.success) throw new Error("Invalid or inconsistent synthetic evidence export.");
  return { evidence: parsed.data, sha256: createHash("sha256").update(bytes).digest("hex") };
}
