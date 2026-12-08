// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { DomainGraph } from "../graph-domain-builder/index.ts";
import type { RecordedTurn } from "./agent-turns.ts";

const receipt = z.object({ label: z.string(), usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }),
  stoppedForBudget: z.boolean() }).or(z.object({ label: z.string(), failed: z.literal(true) }));
/** Describes parity Check. */
export type ParityCheck = { id: string; passed: boolean };
const items = z.array(z.string().min(1).max(500)).max(25).default([]);
/** Defines documentation Config. */
export const documentationConfig = z.strictObject({
  legacy: items, target: items, run: items, deploy: items, cutover: items, summarize: z.boolean().default(false),
});
/** Describes documentation Input. */
export interface DocumentationInput {
  runId: string;
  title: string;
  receiptsDir?: string;
  candidate?: { commit: string; generationRun: string; verified: boolean };
  recordedTurns?: { runId: string; turns: RecordedTurn[] }[];
  outputDir: string;
  graph: { load(runId: string): Promise<DomainGraph> };
  legacy: string[];
  target: string[];
  run: string[];
  deploy: string[];
  cutover: string[];
  parity?: { checks: ParityCheck[]; status: string };
  commentary?: string;
}

const cell = (value: string) => value.replace(/[&<>`|]/g, char => `&#${char.charCodeAt(0)};`).replace(/[\r\n]/g, " ");
const list = (items: string[]) => items.length ? items.map(item => `- ${cell(item)}`).join("\n") : "No evidence recorded.";

/** Run Documentation. */
export async function runDocumentation(input: DocumentationInput) {
  const graph = await input.graph.load(input.runId);
  const receiptsDir = input.receiptsDir;
  const entries = receiptsDir ? await readdir(receiptsDir, { withFileTypes: true }) : [];
  const receipts = await Promise.all(entries.filter(entry => entry.isFile() && /^\d+-[a-z0-9_-]+\.json$/i.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(async entry => receipt.parse(JSON.parse(await readFile(path.join(receiptsDir!, entry.name), "utf8")))));
  const turns = input.recordedTurns?.flatMap(({ runId, turns }) => turns.map(turn =>
    `${runId}/${turn.id} (${turn.runtime}, model: ${turn.model}): ${turn.usage.input} input / ${turn.usage.output} output tokens`)) ??
    receipts.map(item => "failed" in item ? `${item.label}: failed (no usage recorded)` :
      `${item.label}: ${item.usage.inputTokens} input / ${item.usage.outputTokens} output tokens${item.stoppedForBudget ? " (budget exceeded)" : ""}`);
  const candidate = input.candidate ?
    `\n\nCandidate: ${cell(input.candidate.commit)}; generation run: ${cell(input.candidate.generationRun)}.${input.candidate.verified ? "" : " Generation receipt provenance was not recorded."}` : "";
  const architecture = (side: "legacy" | "target", details: string[]) =>
    `${list(details)}\n\n### Graph evidence\n${list(graph.nodes.filter(item => item.kind.startsWith(`${side}-`)).map(item => `${item.kind}: ${item.name}${item.source ? ` (${item.source})` : ""}`))}`;
  const pass = input.parity?.checks.filter(check => check.passed).length;
  const linksBySource = new Map<string, string[]>();
  for (const edge of graph.links) {
    const links = linksBySource.get(edge.from) ?? [];
    links.push(`${edge.to} (${edge.label})`);
    linksBySource.set(edge.from, links);
  }
  const docs = {
    "legacy-architecture.md": architecture("legacy", input.legacy),
    "modernized-architecture.md": architecture("target", input.target),
    "domain-api-model.md": `${graph.nodes.length} nodes; ${graph.links.length} edges.\n\n${list(graph.nodes.map(item => `${item.id} (${item.kind}): ${item.name}`))}\n\n${list([...linksBySource].map(([from, links]) => `${from} → ${links.join("; ")}`))}`,
    "run-deploy-cutover.md": `### Run\n${list(input.run)}\n\n### Deploy\n${list(input.deploy)}\n\n### Cutover\n${list(input.cutover)}`,
    "parity-summary.md": `${input.parity ? `Status: ${cell(input.parity.status)}. ${pass}/${input.parity.checks.length} checks passed.\n\n${list(input.parity.checks.map(check => `${check.id}: ${check.passed ? "pass" : "fail"}`))}` : "Parity was not measured."}${candidate}\n\n### Agent turns\n${list(turns)}${input.commentary ? `\n\n### Advisory summary\n${cell(input.commentary)}` : ""}`,
  };
  await mkdir(input.outputDir, { recursive: true });
  return Promise.all(Object.entries(docs).map(async ([name, body]) => {
    const file = path.join(input.outputDir, name);
    await writeFile(file, `# ${cell(input.title)} — ${name.slice(0, -3).replaceAll("-", " ")}\n\nRun: ${cell(input.runId)}\n\n${body}\n`);
    return file;
  }));
}
