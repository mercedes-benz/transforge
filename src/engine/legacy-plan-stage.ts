// Implements legacy plan stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { legacyGateNames } from "../../modules/decision-rules/index.ts";
import { readLegacyInventory, type LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { graphEmbedder } from "../../modules/graph-domain-builder/embedding.ts";
import { modelJobEmbedding } from "../agents/graph-embedding.ts";
import { readSeedExport } from "../checks/legacy-seed-export.ts";
import { legacyTorqueSchema } from "../checks/legacy-torque-schema.ts";
import { defaultDatabaseUrl } from "../esb/dbos.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";
import { legacyDecisionMetrics } from "./legacy-decision-metrics.ts";
import { writeJson } from "./fsutil.ts";
import { planLegacyInventory } from "./legacy-plan.ts";
import { legacyEntryPoints } from "./legacy-entry-points.ts";
import { recordDispatchRevision } from "./legacy-dispatch-revision.ts";
import { legacyReplayDraft } from "./legacy-replay-draft.ts";
import { recordLegacyTraceability } from "./legacy-traceability.ts";

/** Defines inventory Digest. */
export const inventoryDigest = (inventory: LegacyInventory) =>
  createHash("sha256").update(JSON.stringify(inventory)).digest("hex");

/** Record Inventory Coverage. */
export async function recordInventoryCoverage(runDir: string, inventory: LegacyInventory, planned: number,
  decisions: ReturnType<typeof legacyDecisionMetrics>, reviewed = false) {
  const provisional = { ...inventory.counts,
    screen: inventory.screenClasses.filter(item => item.classification === "forward-target").length,
    error: inventory.errorClasses.filter(item => item.defined && item.referencedInCode).length,
  };
  await writeJson(path.join(runDir, reviewed ? "inventory-coverage-reviewed.json" : "inventory-coverage.json"), {
    raw: inventory.counts, provisional, planned, unassigned: decisions.missingExclusions.length,
    unresolved: inventory.unresolved.length,
    blocking: [...legacyGateNames.filter(gate => !(gate in decisions.gates) ||
      decisions.gates[gate as keyof typeof decisions.gates] !== "passed"), ...decisions.missingInputs],
  });
}

/** Returns evaluate Legacy Decisions. */
export async function evaluateLegacyDecisions(inventory: LegacyInventory,
  schema: Awaited<ReturnType<typeof legacyTorqueSchema>>, input?: LegacyDecisions, seedDirectory = process.env.TF4_VERIFY_SEED_DIR) {
  const metrics = legacyDecisionMetrics(inventory, input);
  const database = input?.database;
  const exportRef = database?.mode !== "not-configured" ? database?.sanitizedExport : undefined;
  const expectedSeed = exportRef && seedDirectory ?
    await readSeedExport(seedDirectory, exportRef, schema.sourceCommit, schema.tables).catch(() => undefined) : undefined;
  if (exportRef && !expectedSeed) metrics.missingInputs.push("sanitized-seed-export");
  const missing = new Set(metrics.missingExclusions);
  const exclusionCandidates = inventory.files.filter(file => missing.has(file.path))
    .map(file => ({ path: file.path, category: file.category ?? "unclassified" }));
  return { metrics, expectedSeed, exclusionCandidates };
}

/** Record Legacy Plan. */
export async function recordLegacyPlan(runId: string, runDir: string, resolved: ResolvedProject, model?: string) {
  const settings = resolved.project.legacyInventory;
  const tracks = resolved.playbook.tracks;
  if (!settings || !tracks) throw new Error("Remote conversion requires a deterministic inventory and track configuration.");
  const inventory = await readLegacyInventory(path.join(runDir, "source"), {
    errorCode: new RegExp(`^${settings.errorCodePrefix}\\d{${settings.errorCodeDigits}}$`),
    fileExchangePaths: settings.fileExchangeDirectories.length
      ? new RegExp(`(?:^|/)(?:${settings.fileExchangeDirectories.join("|")})(?:/|$)`, "i") : undefined,
  });
  const plan = planLegacyInventory(inventory, tracks);
  const entryPoints = legacyEntryPoints(inventory, resolved.project.source.commit);
  await writeJson(path.join(runDir, "inventory", "business_inventory.json"), inventory);
  await writeJson(path.join(runDir, "inventory", "plan.json"), plan);
  await writeJson(path.join(runDir, "inventory", "entry-points.json"), entryPoints);
  if (resolved.playbook.legacyDispatch)
    await recordDispatchRevision(runDir, entryPoints, inventory.nodes.filter(node => node.kind === "action"), resolved.playbook.legacyDispatch);
  const replay = await legacyReplayDraft(path.join(runDir, "source"), inventory, entryPoints, resolved.project.parityReadOnlyPaths ?? []);
  await writeJson(path.join(runDir, "inventory", "replay-manifest-draft.json"), replay);
  const unassigned = new Set(inventory.files.filter(file => !file.assigned).map(file => file.path));
  const traceability = await recordLegacyTraceability(runDir, entryPoints.sourceCommit, inventory,
    resolved.project.legacyDecisions?.exclusions.filter(item => unassigned.has(item.path)) ?? []);
  const schema = await legacyTorqueSchema(path.join(runDir, "source"), entryPoints.sourceCommit,
    inventory.files.map(file => file.path), inventory.nodes.filter(node => node.kind === "table").map(node => node.name));
  await writeJson(path.join(runDir, "inventory", "schema-structure.json"), schema);
  const { metrics: decisions, expectedSeed, exclusionCandidates } = await evaluateLegacyDecisions(inventory, schema, resolved.project.legacyDecisions);
  await writeJson(path.join(runDir, "inventory", "decision-metrics.json"), {
    ...decisions, exclusionCandidates, decisions: resolved.project.legacyDecisions,
  });
  await recordInventoryCoverage(runDir, inventory, plan.units.length, decisions);
  const graph = new PostgresGraph(defaultDatabaseUrl);
  await graph.save(runId, {
    nodes: [
      ...inventory.nodes.map(node => ({ id: node.id, kind: node.kind, name: node.name.slice(0, 240),
        source: `${node.citations[0]!.path}:${node.citations[0]!.line}`.slice(0, 240) })),
      ...tracks.map(track => ({ id: `track:${track.id}`, kind: "track", name: track.archetype })),
    ],
    links: [
      ...inventory.links,
      ...plan.units.map(unit => ({ from: unit.id, to: `track:${unit.track}`, label: "assigned-to" })),
      ...tracks.flatMap(track => track.dependsOn.map(id => ({ from: `track:${track.id}`, to: `track:${id}`, label: "depends-on" }))),
    ],
  });
  const embed = graphEmbedder(model, modelJobEmbedding);
  await graph.backfillEmbeddings(model ? async text => {
    // Bound a model request at line boundaries. Every partition contributes to the graph vector.
    const chunks: string[] = [];
    let chunk = "";
    for (const line of text.split("\n")) {
      if (Buffer.byteLength(chunk + line) > 6000) { chunks.push(chunk); chunk = ""; }
      chunk += line + "\n";
    }
    if (chunk) chunks.push(chunk);
    let values: number[] | undefined;
    for (const part of chunks) {
      const result = await embed(part);
      if (!result) continue;
      if (!values) values = result.values;
      else {
        if (values.length !== result.values.length) throw new Error("Inconsistent graph embedding dimensions.");
        values = values.map((value, i) => value + result.values[i]!);
      }
    }
    return values && { model: `codex:${model}`, values: values.map(value => value / chunks.length) };
  } : embed, model && `codex:${model}`, runId);
  return { units: plan.units, tracks: plan.tracks, nodes: inventory.nodes, gates: decisions.gates, missingInputs: decisions.missingInputs,
    entryPoints, traceability, schema, expectedSeed, replay, inventorySha256: inventoryDigest(inventory),
    decisionReview: { metrics: decisions, exclusionCandidates, decisions: resolved.project.legacyDecisions ??
      { exclusions: [], libraries: [], database: { mode: "not-configured" as const } } } };
}
