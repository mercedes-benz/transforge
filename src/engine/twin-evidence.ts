// Links raw generation receipts to the candidate and assembles twin run documentation.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readRecordedTurns } from "../../modules/doc-runner/agent-turns.ts";
import { runDocumentation, type DocumentationInput } from "../../modules/doc-runner/index.ts";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import { writeJson } from "./fsutil.ts";

const hex = (size: number) => z.string().regex(new RegExp(`^[a-f0-9]{${size}}$`));
const name = "generation-provenance.json";
const generation = (label: string) => /^generate(?:-|$)/.test(label);
const provenance = z.strictObject({
  generationRun: z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/), commit: hex(40), graph: z.boolean(),
  receipts: z.array(z.strictObject({ id: z.string().regex(/^\d{3,}-generate(?:-[a-z0-9_-]+)?$/i), sha256: hex(64) })),
});
const parity = z.object({ status: z.string(), rounds: z.array(z.array(z.object({ id: z.string(), passed: z.boolean() }))) });
const optional = (file: string) => readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return;
  throw error;
});

/** Records the generation run and content hashes before validation may add any turns. */
export async function recordTwinGeneration(runDir: string, generationRun: string, commit: string, graph: boolean) {
  const turns = await readRecordedTurns(runDir, generation);
  await writeJson(path.join(runDir, name), provenance.parse({
    generationRun, commit, graph, receipts: turns.map(({ id, sha256 }) => ({ id, sha256 })),
  }));
}

/** Checks that replay evidence belongs to the exact candidate, without reassigning receipts to the replay. */
export async function readTwinGeneration(runDir: string, generationRun: string, commit: string) {
  const text = await optional(path.join(runDir, name));
  if (!text) return;
  const recorded = provenance.parse(JSON.parse(text));
  const turns = await readRecordedTurns(runDir, generation);
  if (recorded.generationRun !== generationRun || recorded.commit !== commit ||
      recorded.receipts.length !== turns.length ||
      recorded.receipts.some((item, index) => item.id !== turns[index]?.id || item.sha256 !== turns[index]?.sha256))
    throw new Error("Candidate generation receipt provenance does not match.");
  return { recorded, turns };
}

/** Writes measured parity and the original generation and current validation turns. */
export async function documentTwin(input: {
  config: Pick<DocumentationInput, "legacy" | "target" | "run" | "deploy" | "cutover">;
  runDir: string; runId: string; title: string; commit: string; candidateRun?: string;
}) {
  const { runDir, runId, title, commit, config } = input;
  const generationRun = input.candidateRun ?? runId;
  const origin = path.join(path.dirname(runDir), generationRun);
  const generated = await readTwinGeneration(origin, generationRun, commit);
  const validation = await readRecordedTurns(runDir, label => !generation(label));
  const text = await optional(path.join(runDir, "parity.json"));
  const measured = text ? parity.parse(JSON.parse(text)) : undefined;
  return runDocumentation({ ...config, runId, title, outputDir: path.join(runDir, "docs"),
    candidate: { generationRun, commit, verified: Boolean(generated?.turns.length) },
    recordedTurns: [{ runId: generationRun, turns: generated?.turns ?? [] }, { runId, turns: validation }],
    graph: { load: async () => generated?.recorded.graph ?
      new PostgresGraph(databaseUrlFromEnv()).load(generationRun) : { nodes: [], links: [] } },
    parity: measured && { status: measured.status, checks: measured.rounds.at(-1) ?? [] },
  });
}
