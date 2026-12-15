// Implements legacy slices.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import type { ArchitectureContract } from "../project/architecture.ts";
import type { LegacyDecisions } from "../project/legacy-decisions.ts";
import { draftContext } from "./legacy-unit.ts";
import type { recordLegacyPlan } from "./legacy-plan-stage.ts";
import type { LockedNfrRules } from "./nfr-contract.ts";

/** Describes slice Plan. */
export type SlicePlan = Pick<Awaited<ReturnType<typeof recordLegacyPlan>>, "units" | "nodes" | "entryPoints"> &
  Partial<Pick<Awaited<ReturnType<typeof recordLegacyPlan>>, "tracks" | "schema" | "traceability">> &
  { decisions?: Pick<LegacyDecisions, "fossMapping"> };
type Unit = SlicePlan["units"][number];
type Entry = SlicePlan["entryPoints"]["actions"][number] | SlicePlan["entryPoints"]["screens"][number];
type Citation = { path: string; line: number };
const citationKey = ({ path, line }: Citation) => JSON.stringify([path, line]);
type Schema = NonNullable<SlicePlan["schema"]>;
type Trace = NonNullable<SlicePlan["traceability"]>;
const tableEvidence = ({ columns, ...table }: Schema["tables"][number]) => ({
  ...table,
  columnFields: ["name", "type", "primary", "foreign", "source"],
  columns: columns.map(({ name, type, primary, foreign, source }) => [
    name, type, primary, foreign ?? null, source.path === table.source.path ? source.line : source,
  ]),
});
type TableEvidence = ReturnType<typeof tableEvidence> & { columnRange?: { first: number; last: number; total: number } };
/** Describes packet. */
export type Packet = {
  unit: Omit<Unit, "dependsOn">; name?: string; entryPoint?: Entry; anchor: string;
  context: Awaited<ReturnType<typeof draftContext>>[number]; phase: "source" | "wiring";
  packet: number; packets: number;
  evidence?: { tables?: TableEvidence[]; sql?: Schema["sql"]; obligations?: Trace["obligations"];
    validation?: Trace["validation"]["rules"] };
};

/** Describes legacy Slice. */
export type LegacySlice = Awaited<ReturnType<typeof legacySlices>>[number];

/** Split Generation Slice. */
export function splitGenerationSlice(slice: LegacySlice, prompt: string, budget: number): LegacySlice[] {
  const groups: Packet[][] = [];
  for (const packet of slice.input.work) {
    const previous = groups.at(-1);
    if (previous?.[0]?.unit.id === packet.unit.id) previous.push(packet);
    else groups.push([packet]);
  }
  const parts = groups.length === 1 ? groups[0]!.map(packet => [packet]) : groups;
  if (parts.length < 2) return [];
  return parts.map(work => {
    const input = { ...slice.input, work };
    return { input, id: createHash("sha256").update(JSON.stringify({ input, prompt })).digest("hex"),
      estimatedRawTokens: Math.ceil(1.65 *
        (Math.ceil(budget * 0.2) + Buffer.byteLength(prompt) + 2 * Buffer.byteLength(JSON.stringify(input)))) };
  });
}

function indexed<T, K>(items: readonly T[], keys: (item: T) => readonly K[]) {
  const index = new Map<K, T[]>();
  for (const item of items) for (const key of new Set(keys(item))) {
    const values = index.get(key) ?? [];
    values.push(item);
    index.set(key, values);
  }
  return index;
}

/** Merge the frozen inventory dependencies with foreign keys in the reviewed schema. */
export function sliceDependencies(plan: SlicePlan) {
  const tableNames = new Map(plan.nodes.filter(node => node.kind === "table")
    .map(node => [node.id, node.name.toUpperCase()]));
  const tableUnits = new Map(plan.units.filter(unit => tableNames.has(unit.id))
    .map(unit => [tableNames.get(unit.id)!, unit.id]));
  const references = new Map(plan.schema?.tables.map(table => [table.name.toUpperCase(), table.columns
    .flatMap(column => column.foreign ? [column.foreign.table.toUpperCase()] : [])]));
  return new Map(plan.units.map(unit => {
    const name = tableNames.get(unit.id);
    const foreign = (name ? references.get(name) ?? [] : []).flatMap(table => {
      const id = tableUnits.get(table);
      return id && id !== unit.id ? [id] : [];
    });
    return [unit.id, [...new Set([...unit.dependsOn, ...foreign])]];
  }));
}

function graphOrder(plan: SlicePlan) {
  const byId = new Map(plan.units.map((unit, index) => [unit.id, { unit, index }]));
  const byTrack = new Map<string, Unit[]>();
  for (const unit of plan.units) {
    const members = byTrack.get(unit.track) ?? [];
    members.push(unit);
    byTrack.set(unit.track, members);
  }
  const trackDeps = new Map(plan.tracks?.map(track => [track.id, track.dependsOn]));
  const dependencies = sliceDependencies(plan);
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const finishedTracks = new Set<string>();
  const ordered: { unit: Unit; index: number; anchor: string }[] = [];
  function include(id: string, anchor: string) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error("Cyclic dependencies in the enterprise slice graph.");
    const item = byId.get(id);
    if (!item) throw new Error("Unknown unit in enterprise slice graph.");
    visiting.add(id);
    for (const track of trackDeps.get(item.unit.track) ?? []) {
      if (finishedTracks.has(track)) continue;
      for (const prior of byTrack.get(track) ?? []) include(prior.id, anchor);
      finishedTracks.add(track);
    }
    for (const dependency of dependencies.get(id) ?? []) include(dependency, anchor);
    visiting.delete(id);
    visited.add(id);
    ordered.push({ ...item, anchor });
  }
  for (const entry of [...plan.entryPoints.actions, ...plan.entryPoints.screens]) include(entry.unit, entry.unit);
  for (const { id, track } of plan.units) include(id, `track:${track}`);
  return ordered;
}

/** Returns legacy Slices. */
export async function legacySlices(runDir: string, plan: SlicePlan, rules: LockedNfrRules,
  architecture: ArchitectureContract | undefined, prompt: string, budget: number, trackBudgets?: Readonly<Record<string, number>>) {
  const nodes = new Map(plan.nodes.map(node => [node.id, node]));
  const entries = new Map([...plan.entryPoints.actions, ...plan.entryPoints.screens].map(entry => [entry.unit, entry]));
  const common = { rules, architecture, entryPointSha256: plan.entryPoints.sha256,
    schemaSha256: plan.schema?.sha256, traceabilitySha256: plan.traceability?.sha256 };
  const promptBytes = Buffer.byteLength(prompt);
  const commonBytes = Buffer.byteLength(JSON.stringify(common));
  const tables = indexed(plan.schema?.tables ?? [], item => [item.name.toUpperCase()]);
  const sql = indexed(plan.schema?.sql ?? [], item => [citationKey(item)]);
  const obligations = indexed(plan.traceability?.obligations ?? [], item =>
    (Array.isArray(item.source) ? item.source : [item.source]).map(citationKey));
  const validation = indexed(plan.traceability?.validation.rules ?? [], item => [citationKey(item.source)]);
  const limitFor = (tracks: readonly string[]) => trackBudgets ?
    Math.floor(0.6 * Math.min(budget, ...tracks.map(track => trackBudgets[track] ?? budget))) : Math.floor(budget * 0.6);
  const reserve = Math.ceil(budget * 0.2);
  const payload = (work: Packet[]) => ({ ...common, work });
  const estimate = (work: Packet[]) => Math.ceil(1.65 *
    (reserve + promptBytes + 2 * (commonBytes + 8 + Buffer.byteLength(JSON.stringify(work)))));
  const slices: { id: string; estimatedRawTokens: number; input: ReturnType<typeof payload> }[] = [];
  let pending: Packet[] = [];
  function flush() {
    if (!pending.length) return;
    const input = payload(pending);
    slices.push({ id: createHash("sha256").update(JSON.stringify({ input, prompt })).digest("hex"),
      estimatedRawTokens: estimate(pending), input });
    pending = [];
  }
  const ordered = graphOrder(plan);
  const cache = { excerpts: new Map<string, string[]>() };
  const contexts = new Map<string, Awaited<ReturnType<typeof draftContext>>>();
  for (let i = 0; i < ordered.length; i += 32)
    await Promise.all(ordered.slice(i, i + 32).map(async ({ unit, index }) =>
      contexts.set(unit.id, await draftContext(runDir, index + 1, unit.id, cache))));
  for (const { unit, anchor } of ordered) {
    const node = nodes.get(unit.id);
    if (!node) throw new Error("Missing inventory node for enterprise slice.");
    const own = new Set(node.citations.map(citationKey));
    const context = (contexts.get(unit.id) ?? []).flat().filter(citation => own.delete(citationKey(citation)));
    if (own.size || !context.length) throw new Error("Enterprise slice does not cover all of its frozen inventory citations.");
    const entry = entries.get(unit.id);
    const screen = entry && "requiredApi" in entry ? entry : undefined;
    const base = { unit: { id: unit.id, kind: unit.kind, track: unit.track }, name: node.name, anchor };
    const source = (context: Packet["context"]): Omit<Packet, "packet" | "packets"> => {
      const keys = context.map(citationKey);
      const cited = new Set(keys);
      const selectedSql = [...new Set(keys.flatMap(key => sql.get(key) ?? []))];
      const selectedObligations = [...new Set(keys.flatMap(key => obligations.get(key) ?? []))];
      const names = unit.kind === "table" ? [node.name] : [];
      const selectedTables = [...new Set([...names, ...selectedSql.map(site => site.table)]
        .flatMap(name => tables.get(name.toUpperCase()) ?? []))];
      const rules = [...new Set(keys.flatMap(key => validation.get(key) ?? []))];
      const evidence = { ...(selectedTables.length && { tables: selectedTables.map(tableEvidence) }),
        ...(selectedSql.length && { sql: selectedSql }), ...(selectedObligations.length && {
          obligations: selectedObligations.map(item => item.kind !== "write-site" ?
            { ...item, source: item.source.filter(location => cited.has(citationKey(location))) } : item),
        }),
        ...(rules.length && { validation: rules }) };
      return { ...base, entryPoint: screen ? { ...screen, requiredApi: [] } : entry, context, phase: "source",
        ...(Object.keys(evidence).length && { evidence }) };
    };
    const fits = (packet: Omit<Packet, "packet" | "packets">) =>
      estimate([{ ...packet, packet: Number.MAX_SAFE_INTEGER, packets: Number.MAX_SAFE_INTEGER }]) <= limitFor([unit.track]);
    type Part = Omit<Packet, "packet" | "packets">;
    const tooLarge = (part: Part) => new Error(`One ${part.phase} entry for ${unit.id} exceeds the enterprise generation pre-dispatch budget.`);
    function split<T>(items: T[], make: (items: T[]) => Part, single?: (part: Part) => Part[]): Part[] {
      const part = make(items);
      if (fits(part)) return [part];
      if (items.length < 2) {
        if (single) return single(part);
        throw tooLarge(part);
      }
      const middle = Math.floor(items.length / 2);
      return [...split(items.slice(0, middle), make, single), ...split(items.slice(middle), make, single)];
    }
    function splitTableEvidence(part: Part) {
      const { tables = [], ...other } = part.evidence ?? {};
      const base = { ...part, evidence: Object.keys(other).length ? other : undefined };
      if (!tables.length || !fits(base)) throw tooLarge(part);
      const fragments = tables.flatMap(table => split(table.columns.map((column, index) => ({ column, index })), columns => {
        const fragment = columns.length === table.columns.length ? table : { ...table,
          columns: columns.map(item => item.column),
          columnRange: { first: columns[0]!.index + 1, last: columns.at(-1)!.index + 1, total: table.columns.length } };
        return { ...base, evidence: { tables: [fragment] } };
      }));
      return Object.keys(other).length ? [base, ...fragments] : fragments;
    }
    const parts = split(context, source, splitTableEvidence);
    if (screen?.requiredApi.length) parts.push(...split(screen.requiredApi, requiredApi =>
      ({ ...base, entryPoint: { ...screen, requiredApi }, context: [], phase: "wiring" })));
    for (const [i, part] of parts.entries()) {
      const packet = { ...part, packet: i + 1, packets: parts.length };
      if (estimate([...pending, packet]) > limitFor([...pending, packet].map(item => item.unit.track))) flush();
      pending.push(packet);
    }
  }
  flush();
  return slices;
}
