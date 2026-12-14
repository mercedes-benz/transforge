// Implements legacy plan.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { inventoryKinds, type InventoryKind, type LegacyInventory } from "../../modules/legacy-inventory/index.ts";

/** Track Archetypes. */
export const trackArchetypes = ["api", "ui", "batch", "scheduler", "file-exchange", "data-migration", "shared"] as const;
/** Describes track Archetype. */
export type TrackArchetype = typeof trackArchetypes[number];
/** Describes legacy Track. */
export type LegacyTrack = { id: string; archetype: TrackArchetype; dependsOn: readonly string[]; globs?: readonly string[] };

const owner: Record<InventoryKind, TrackArchetype> = {
  action: "api", screen: "ui", form: "api", validation: "api", table: "data-migration", error: "api",
  batch: "batch", scheduler: "scheduler", "file-exchange": "file-exchange",
};
type Unit = { id: string; track: string; kind: InventoryKind | "file"; dependsOn: string[] };
export type LegacyPlanNode = Omit<LegacyInventory["nodes"][number], "kind"> & { kind: Unit["kind"] };

/** Plan Legacy Inventory. */
export function planLegacyInventory(inventory: LegacyInventory, tracks: readonly LegacyTrack[]) {
  const byId = new Map(tracks.map(track => [track.id, track]));
  const byArchetype = new Map(tracks.map(track => [track.archetype, track]));
  if (byId.size !== tracks.length || byArchetype.size !== tracks.length) throw new Error("Duplicate legacy plan track.");
  const units = new Map<string, Unit>();
  const byTrack = new Map<string, string[]>();
  const trackOrder = topologicalOrder(new Map(tracks.map(track => [track.id, new Set(track.dependsOn)])));
  for (const node of inventory.nodes) {
    const track = byArchetype.get(owner[node.kind]);
    if (!track) throw new Error(`Missing track for inventory kind: ${node.kind}.`);
    units.set(node.id, { id: node.id, kind: node.kind, track: track.id, dependsOn: [] });
    const siblings = byTrack.get(track.id) ?? [];
    siblings.push(node.id);
    byTrack.set(track.id, siblings);
  }
  if (units.size !== inventory.nodes.length) throw new Error("Duplicate legacy plan work unit.");
  const dependencies = new Map([...units.keys()].map(id => [id, new Set<string>()]));
  for (const { from, to, label } of inventory.links) {
    if (!units.has(from) || !units.has(to)) throw new Error("Legacy inventory graph contains a dangling edge.");
    if (label === "renders") dependencies.get(to)!.add(from);
    else if (label === "uses-table" || label === "uses-form" || label === "references-error" || label === "validates")
      dependencies.get(from)!.add(to);
  }
  // A barrier depends on its whole track; it cannot be reached if an upstream track waits on it.
  const barriers = new Map<string, Set<string>>();
  for (const unit of units.values()) barriers.set(`unit:${unit.id}`, new Set(
    [...[...dependencies.get(unit.id)!].map(id => `unit:${id}`), ...byId.get(unit.track)!.dependsOn.map(id => `track:${id}`)]));
  for (const track of tracks) barriers.set(`track:${track.id}`, new Set(
    [...(byTrack.get(track.id) ?? []).map(id => `unit:${id}`), ...track.dependsOn.map(id => `track:${id}`)]));
  const orderedUnits = topologicalOrder(barriers).filter(id => id.startsWith("unit:")).map(node => {
    const id = node.slice(5);
    return { ...units.get(id)!, dependsOn: [...dependencies.get(id)!].sort() };
  });
  return { tracks: trackOrder.map(id => byId.get(id)!), units: orderedUnits,
    coverage: Object.fromEntries(inventoryKinds.map(kind => [kind, { planned: orderedUnits.filter(unit => unit.kind === kind).length, total: inventory.counts[kind] }])),
    unresolved: inventory.unresolved };
}

function topologicalOrder(graph: ReadonlyMap<string, ReadonlySet<string>>) {
  const graphIds = [...graph.keys()].sort();
  const degree = new Map(graphIds.map(id => [id, graph.get(id)!.size]));
  const successors = new Map<string, string[]>();
  for (const id of graphIds) {
    for (const dependency of graph.get(id)!) {
      if (!graph.has(dependency)) throw new Error("Unknown legacy plan dependency.");
      const owners = successors.get(dependency) ?? [];
      owners.push(id);
      successors.set(dependency, owners);
    }
  }
  const order = graphIds.filter(id => !degree.get(id));
  for (const id of order) {
    for (const successor of successors.get(id) ?? []) {
      const remaining = degree.get(successor)! - 1;
      degree.set(successor, remaining);
      if (!remaining) order.push(successor);
    }
  }
  if (order.length !== graph.size) throw new Error("Cyclic legacy plan dependencies.");
  return order;
}
