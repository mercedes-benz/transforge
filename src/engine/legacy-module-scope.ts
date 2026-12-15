// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import type { LegacyInventory } from "../../modules/legacy-inventory/index.ts";
import type { SeedSummary } from "../checks/legacy-seed-export.ts";
import type { ModuleScope } from "../project/module-scope.ts";
import { bindLegacyEntryPoints } from "./legacy-entry-points.ts";
import { proposeFileTracks, reviewedFileUnits } from "./legacy-file-tracks.ts";
import type { recordLegacyPlan } from "./legacy-plan-stage.ts";

type Plan = Awaited<ReturnType<typeof recordLegacyPlan>>;
type Source = Pick<Plan, "units" | "entryPoints" | "inventorySha256"> & Partial<Pick<Plan, "tracks">>;
const hash = (value: object) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function projectLegacyModule(scope: ModuleScope, plan: Source, inventory: LegacyInventory, schema: Plan["schema"],
  expectedSeed: readonly SeedSummary[] | undefined, files: ReturnType<typeof reviewedFileUnits>, excluded: ReadonlySet<string>,
  allowAssumedSeed = false) {
  if (scope.inventorySha256 !== plan.inventorySha256 || (!allowAssumedSeed && (schema.unresolved.length || !expectedSeed?.length)) ||
      schema.sourceCommit !== plan.entryPoints.sourceCommit) return;
  const full = [...plan.entryPoints.actions, ...plan.entryPoints.screens].map(entry => entry.unit);
  const actions = new Set(plan.entryPoints.actions.map(entry => entry.unit));
  const selected = new Set(scope.entryPoints);
  const validEntries = new Set([...full, ...inventory.links.filter(link => link.label === "renders" && selected.has(link.from)).map(link => link.to)]);
  if (scope.entryPoints.some(id => !validEntries.has(id)) || !scope.entryPoints.some(id => actions.has(id))) return;
  const unitsById = new Map(plan.units.map(unit => [unit.id, unit]));
  const nodesById = new Map(inventory.nodes.map(node => [node.id, node]));
  const tableNodes = new Map(inventory.nodes.filter(node => node.kind === "table").map(node => [node.name.toUpperCase(), node.id]));
  const schemaTables = new Map(schema.tables.map(table => [table.name, table]));
  const summaries = expectedSeed ? new Map(expectedSeed.map(row => [row.table, row])) : undefined;
  const tables = new Set(scope.tables);
  for (const name of tables) {
    const table = schemaTables.get(name);
    if (!table || !tableNodes.has(name) || (summaries && !summaries.has(name))) return;
    for (const column of table.columns) if (column.foreign) tables.add(column.foreign.table);
    selected.add(tableNodes.get(name)!);
  }
  const neededViews = new Map<string, string[]>();
  for (const link of inventory.links) {
    if (link.label === "renders")
      neededViews.set(link.from, [...neededViews.get(link.from) ?? [], link.to]);
  }
  const paths = new Set(scope.files);
  const citations = new Set<string>();
  for (const id of selected) {
    const unit = unitsById.get(id), node = nodesById.get(id);
    if (!unit || !node || (node.kind === "table" && !tables.has(node.name.toUpperCase()))) return;
    for (const dep of [...unit.dependsOn.filter(dep => node.kind !== "screen" || !actions.has(dep)), ...neededViews.get(id) ?? []]) selected.add(dep);
    for (const cite of node.citations) citations.add(cite.path);
  }
  if (full.some(id => selected.has(id) && !scope.entryPoints.includes(id))) return;
  const reviewedPaths = new Set(files.map(file => file.node.name));
  const supportingFiles = inventory.files.filter(file => file.assigned && paths.has(file.path) &&
    !citations.has(file.path) && !reviewedPaths.has(file.path));
  const supporting = reviewedFileUnits(proposeFileTracks({
    ...inventory, files: supportingFiles.map(file => ({ ...file, assigned: false })),
  }, plan.tracks ?? [])?.proposals ?? []);
  for (const file of supporting) reviewedPaths.add(file.node.name);
  for (const file of paths) if ((!reviewedPaths.has(file) && !citations.has(file)) || excluded.has(file)) return;
  for (const file of citations) {
    if (excluded.has(file)) return;
    paths.add(file);
  }
  if (inventory.unresolved.some(item => selected.has(item.from))) return;
  if (schema.sql.some(site => paths.has(site.path) && !tables.has(site.table.toUpperCase()))) return;
  const unresolved = allowAssumedSeed ? schema.unresolved.filter(item =>
    ("table" in item && typeof item.table === "string" && tables.has(item.table.toUpperCase())) ||
    ("path" in item && typeof item.path === "string" && paths.has(item.path))) : schema.unresolved;
  if (unresolved.length) return;
  const selectedActions = plan.entryPoints.actions.filter(action => selected.has(action.unit));
  const selectedRoutes = new Set(selectedActions.map(action => action.api.route));
  const entryPoints = bindLegacyEntryPoints(plan.entryPoints.sourceCommit,
    selectedActions,
    plan.entryPoints.screens.filter(screen => selected.has(screen.unit))
      .map(screen => ({ ...screen, requiredApi: screen.requiredApi.filter(api => selectedRoutes.has(api.route)) })),
    plan.entryPoints.backend);
  const selectedFiles = [...files.filter(file => paths.has(file.node.name)), ...supporting];
  const units = [...plan.units.filter(unit => selected.has(unit.id))
    .map(unit => ({ ...unit, dependsOn: unit.dependsOn.filter(dep => selected.has(dep)) })),
    ...selectedFiles.map(file => file.unit)];
  const sourceNodes = inventory.nodes.filter(node => selected.has(node.id));
  const nodes = [...sourceNodes, ...selectedFiles.map(file => file.node)];
  const { sha256: fullSchemaSha256, ...structure } = schema;
  const projected = { ...structure, unresolved, tables: schema.tables.filter(table => tables.has(table.name)),
    sql: schema.sql.filter(site => paths.has(site.path)), fullSchemaSha256 };
  const included = full.filter(id => selected.has(id)).sort();
  const coverage = { included, deferred: full.filter(id => !selected.has(id)).sort(),
    selected: included.length, total: full.length };
  const receipt = { sourceCommit: entryPoints.sourceCommit, scope, coverage, fullSchemaSha256,
    schemaTables: [...tables].sort(), files: [...paths].sort(),
    workUnits: units.map(unit => unit.id), entryPointSha256: entryPoints.sha256 };
  return { receipt, units, nodes, entryPoints, schema: { ...projected, sha256: hash(projected) },
    expectedSeed: expectedSeed?.filter(row => tables.has(row.table)),
    inventory: { ...inventory, nodes: sourceNodes, files: inventory.files.filter(file => paths.has(file.path)),
      links: inventory.links.filter(link => selected.has(link.from) && selected.has(link.to)) } };
}
