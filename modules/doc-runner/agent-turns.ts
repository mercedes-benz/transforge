// Reads raw runtime receipts for documentation and candidate provenance.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const count = z.number().int().nonnegative();
const turnDirectory = /^\d{3,}-([a-z0-9_-]+)$/i;
const receipt = z.object({
  runtime: z.string().min(1).max(100), model: z.string().min(1).max(100),
  usage: z.object({ input: count, output: count }),
});
/** Describes a raw receipt without copying provider-specific telemetry into a report. */
export type RecordedTurn = z.infer<typeof receipt> & { id: string; label: string; sha256: string };

/** Reads only regular receipt files contained in the run directory. */
export async function readRecordedTurns(runDir: string, accepts = (_label: string) => true): Promise<RecordedTurn[]> {
  const agent = path.join(runDir, "agent");
  const entries = await readdir(agent, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const root = await realpath(runDir);
  const turns = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const label = turnDirectory.exec(entry.name)?.[1];
    if (!entry.isDirectory() || !label || !accepts(label)) continue;
    const relative = path.join("agent", entry.name, "output", "receipt.json");
    const file = path.join(root, relative);
    const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return;
      throw error;
    });
    if (!stat) continue;
    if (!stat.isFile() || stat.size > 1_000_000 || await realpath(file) !== file) throw new Error("Invalid agent turn receipt.");
    const bytes = await readFile(file);
    turns.push({ ...receipt.parse(JSON.parse(bytes.toString("utf8"))), id: entry.name, label,
      sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return turns;
}
