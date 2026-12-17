// Implements documentation stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { runDocumentation } from "../../modules/doc-runner/index.ts";
import { PostgresGraph, type DomainGraph } from "../../modules/graph-domain-builder/index.ts";
import type { Agent } from "../agents/agent.ts";
import { renderPrompt } from "../agents/assets.ts";
import { salvageOutputSchema } from "../checks/schemas.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import type { ConvertOutcome } from "./convert-stage.ts";
import type { Stage, SalvageSummary } from "./types.ts";

/** Returns documentation Stage. */
export async function documentationStage(stage: Stage, resolved: ResolvedProject, runId: string, runDir: string,
  salvage: SalvageSummary, outcomes: ConvertOutcome[], agent: Agent) {
  const config = resolved.playbook.documentation;
  if (!config) return;
  const graph = new PostgresGraph(databaseUrlFromEnv());
  const receiptsDir = path.join(runDir, "receipts");
  const parity = outcomes.length ? { status: "passed", checks: outcomes.flatMap(outcome =>
    resolved.playbook.convert.slices.find(slice => slice.id === outcome.slice)!.scenarios.map(id => ({ id: `${outcome.slice}/${id}`, passed: true }))) } : undefined;
  await stage.run("documentation:graph", async () => {
    const snapshot: DomainGraph = { nodes: [], links: [] };
    for (const category of resolved.playbook.salvage.categories.filter(item => item.kind === "graph" && salvage.hashes[item.id])) {
      const parsed = salvageOutputSchema("graph").parse(JSON.parse(await readFile(path.join(runDir, category.output), "utf8")));
      if (!("nodes" in parsed)) continue;
      for (const node of parsed.nodes) snapshot.nodes.push({ id: `${category.id}/${node.id}`, kind: "legacy-graph", name: node.id,
        ...("path" in node.citation ? { source: node.citation.path.slice(0, 240) } : {}) });
      for (const edge of parsed.links) snapshot.links.push({ from: `${category.id}/${edge.from}`, to: `${category.id}/${edge.to}`, label: edge.label || "links to" });
    }
    for (const outcome of outcomes)
      snapshot.nodes.push({ id: `conversion/${outcome.slice}`, kind: "target-conversion", name: outcome.slice, source: outcome.commit });
    await graph.save(runId, snapshot);
    return { nodes: snapshot.nodes.length, links: snapshot.links.length };
  });
  const commentary = config.summarize && outcomes.length ? await stage.run("documentation:summary", async () => {
    const cwd = path.join(runDir, "documentation-work");
    await mkdir(cwd, { recursive: true });
    try {
      const result = await agent.run({ label: "summary-documentation", role: "summary", cwd,
        prompt: await renderPrompt("documentation", { outcomes: JSON.stringify({ runId, outcomes, checks: parity?.checks }) }, stage.assets) }, { perTurnRawTokens: 0 });
      return result.lastMessage.slice(0, 1_000);
    } catch { return null; }
  }) : null;
  await stage.run("documentation:write", async () => {
    await mkdir(receiptsDir, { recursive: true });
    return runDocumentation({ ...config, runId, title: resolved.playbook.title, receiptsDir,
      outputDir: path.join(runDir, "docs"), graph, parity, ...(commentary ? { commentary } : {}) });
  });
}
