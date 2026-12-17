// Implements legacy plan stage.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import path from "node:path";
import { requiredGateNames } from "../../modules/decision-rules/index.ts";
import { readLegacyInventory, type LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import { PostgresGraph } from "../../modules/graph-domain-builder/index.ts";
import { graphEmbedder } from "../../modules/graph-domain-builder/embedding.ts";
import { modelJobEmbedding } from "../agents/graph-embedding.ts";
import { readLegacyDatabaseBaseline } from "../checks/legacy-schema-baseline.ts";
import { legacyTorqueSchema } from "../checks/legacy-torque-schema.ts";
import { legacySqlSchema } from "../checks/legacy-sql-schema.ts";
import { legacyLaravelSchema } from "../checks/legacy-laravel-schema.ts";
import { legacyNhibernateSchema } from "../checks/legacy-nhibernate-schema.ts";
import { databaseUrlFromEnv } from "../esb/dbos.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";
import { legacyDecisionMetrics } from "./legacy-decision-metrics.ts";
import { writeJson } from "./fsutil.ts";
import { planLegacyInventory, type LegacyPlanNode, type LegacyTrack } from "./legacy-plan.ts";
import { backendTarget, type BackendTarget } from "../playbook/target-stack.ts";
import { legacyEntryPoints } from "./legacy-entry-points.ts";
import { recordDispatchRevision } from "./legacy-dispatch-revision.ts";
import { legacyReplayDraft } from "./legacy-replay-draft.ts";
import { recordLegacyTraceability } from "./legacy-traceability.ts";
import { proposeFileTracks } from "./legacy-file-tracks.ts";

/** Defines inventory Digest. */
export const inventoryDigest = (inventory: LegacyInventory) =>
  createHash("sha256").update(JSON.stringify(inventory)).digest("hex");

const diagnosticCounts = (diagnostics: NonNullable<LegacyInventory["diagnostics"]>) => ({
  blocking: diagnostics.filter(item => item.severity === "blocking").length, high: diagnostics.filter(item => item.severity === "high").length,
  medium: diagnostics.filter(item => item.severity === "medium").length, low: diagnostics.filter(item => item.severity === "low").length });

/** Record Inventory Coverage. */
export async function recordInventoryCoverage(runDir: string, inventory: LegacyInventory, planned: number,
  decisions: ReturnType<typeof legacyDecisionMetrics>, reviewed = false, backend: BackendTarget = "spring-boot") {
  const provisional = { ...inventory.counts,
    screen: inventory.screenClasses.filter(item => item.classification === "forward-target").length,
    error: inventory.errorClasses.filter(item => item.defined && item.referencedInCode).length,
  };
  await writeJson(path.join(runDir, reviewed ? "inventory-coverage-reviewed.json" : "inventory-coverage.json"), {
    raw: inventory.counts, provisional, planned, unassigned: decisions.missingExclusions.length,
    unresolved: inventory.unresolved.length,
    ...(inventory.diagnostics && { discovery: diagnosticCounts(inventory.diagnostics) }),
    blocking: [...requiredGateNames(backend).filter(gate => !(gate in decisions.gates) ||
      decisions.gates[gate as keyof typeof decisions.gates] !== "passed"), ...decisions.missingInputs],
  });
}

/** Returns evaluate Legacy Decisions. */
export async function evaluateLegacyDecisions(inventory: LegacyInventory,
  schema: Parameters<typeof readLegacyDatabaseBaseline>[2], input?: LegacyDecisions, seedDirectory = process.env.TF4_VERIFY_SEED_DIR,
  tracks: readonly LegacyTrack[] = []) {
  const metrics = legacyDecisionMetrics(inventory, input, tracks);
  const database = input?.database;
  const exportRef = database?.mode !== "not-configured" ? database?.sanitizedExport : undefined;
  if (inventory.diagnostics?.some(item => item.severity === "blocking")) metrics.missingInputs.push("complete-source-checkout");
  const baseline = exportRef && seedDirectory ?
    await readLegacyDatabaseBaseline(seedDirectory, exportRef, schema).catch(() => undefined) : undefined;
  if (exportRef && !baseline) metrics.missingInputs.push("sanitized-seed-export");
  if (schema.migrationFiles?.length && schema.unresolved.length && exportRef && !("baseline" in (baseline?.schema ?? schema)))
    metrics.missingInputs.push("legacy-schema-baseline");
  const missing = new Set(metrics.missingExclusions);
  const exclusionCandidates = inventory.files.filter(file => missing.has(file.path))
    .map(file => ({ path: file.path, category: file.category ?? "unclassified" }));
  const fileTracks = proposeFileTracks(inventory, tracks, input);
  return { metrics, baseline, exclusionCandidates, ...(fileTracks && { fileTracks }) };
}

/** Record Legacy Plan. */
export async function recordLegacyPlan(runId: string, runDir: string, resolved: ResolvedProject, model?: string) {
  const settings = resolved.project.legacyInventory;
  const { tracks, legacyInventory: adapter } = resolved.playbook;
  if ((!settings && !adapter) || !tracks) throw new Error("Remote conversion requires a deterministic inventory and track configuration.");
  const sqlDialect = resolved.playbook.inventorySettings?.sqlDialect;
  const inventory = await readLegacyInventory(path.join(runDir, "source"), {
    adapter, sqlDialect,
    errorCode: settings ? new RegExp(`^${settings.errorCodePrefix}\\d{${settings.errorCodeDigits}}$`) : /(?!)/,
    fileExchangePaths: settings?.fileExchangeDirectories.length
      ? new RegExp(`(?:^|/)(?:${settings.fileExchangeDirectories.join("|")})(?:/|$)`, "i") : undefined,
  });
  const plan = planLegacyInventory(inventory, tracks);
  const entryPoints = legacyEntryPoints(inventory, resolved.project.source.commit, backendTarget(resolved.playbook.targetStack));
  await writeJson(path.join(runDir, "inventory", "business_inventory.json"), inventory);
  await writeJson(path.join(runDir, "inventory", "plan.json"), plan);
  await writeJson(path.join(runDir, "inventory", "entry-points.json"), entryPoints);
  if (resolved.project.architecture)
    await writeJson(path.join(runDir, "inventory", "architecture-contract.json"), resolved.project.architecture);
  if (resolved.playbook.legacyDispatch)
    await recordDispatchRevision(runDir, entryPoints, inventory.nodes.filter(node => node.kind === "action"), resolved.playbook.legacyDispatch);
  const replay = await legacyReplayDraft(path.join(runDir, "source"), inventory, entryPoints, resolved.project.parityReadOnlyPaths ?? []);
  await writeJson(path.join(runDir, "inventory", "replay-manifest-draft.json"), replay);
  const unassigned = new Set(inventory.files.filter(file => !file.assigned).map(file => file.path));
  const traceability = await recordLegacyTraceability(runDir, entryPoints.sourceCommit, inventory,
    resolved.project.legacyDecisions?.exclusions.filter(item => unassigned.has(item.path)) ?? []);
  if (inventory.diagnostics) await writeJson(path.join(runDir, "inventory", "discovery-diagnostics.json"),
    { version: 1, counts: diagnosticCounts(inventory.diagnostics), diagnostics: inventory.diagnostics });
  const inspectSchema = adapter === "laravel" ? legacyLaravelSchema : adapter === "dotnet" ? legacyNhibernateSchema :
    adapter === "spring-mvc" ? legacySqlSchema : legacyTorqueSchema;
  const schema = await inspectSchema(path.join(runDir, "source"), entryPoints.sourceCommit,
    inventory.files.map(file => file.path), inventory.nodes.filter(node => node.kind === "table").map(node => node.name), sqlDialect);
  await writeJson(path.join(runDir, "inventory", "schema-structure.json"), schema);
  const { metrics: decisions, baseline, exclusionCandidates, fileTracks } = await evaluateLegacyDecisions(
    inventory, schema, resolved.project.legacyDecisions, undefined, tracks);
  await writeJson(path.join(runDir, "inventory", "decision-metrics.json"), {
    ...decisions, exclusionCandidates, decisions: resolved.project.legacyDecisions,
  });
  await recordInventoryCoverage(runDir, inventory, plan.units.length, decisions, false, backendTarget(resolved.playbook.targetStack));
  const graph = new PostgresGraph(databaseUrlFromEnv());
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
  const nodes: LegacyPlanNode[] = inventory.nodes;
  const names = new Map(inventory.nodes.map(node => [node.id, node.name]));
  const frozenInventorySha256 = inventoryDigest(inventory);
  return { units: plan.units, tracks: plan.tracks, nodes, gates: decisions.gates, missingInputs: decisions.missingInputs,
    entryPoints, traceability, schema, expectedSeed: baseline?.expectedSeed, replay,
    readOnlyPaths: resolved.project.parityReadOnlyPaths ?? [], inventorySha256: frozenInventorySha256,
    decisionReview: { metrics: decisions, exclusionCandidates, ...(fileTracks && { fileTracks }), scopeInventory: {
      inventorySha256: frozenInventorySha256, entryPoints: [...entryPoints.actions, ...entryPoints.screens].map(({ unit }) => ({
        id: unit, name: names.get(unit) ?? unit,
      })), tables: inventory.nodes.filter(node => node.kind === "table").map(node => node.name).sort(),
    }, decisions: resolved.project.legacyDecisions ??
      { exclusions: [], libraries: [], database: { mode: "not-configured" as const } } } };
}
