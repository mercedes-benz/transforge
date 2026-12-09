// Implements age.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { createHash } from "node:crypto";
import type { Client } from "pg";
import type { DomainGraph } from "./index.ts";

const relations = {
  CALLS: "CALLS",
  READS_TABLE: "READS_TABLE",
  MUTATES_STATE: "MUTATES_STATE",
  PROTECTED_BY_ROLE: "PROTECTED_BY_ROLE",
} as const;

/** Returns relation Type. */
export function relationType(label: string) {
  const key = label.trim().toUpperCase().replace(/\s+/g, "_");
  return Object.hasOwn(relations, key) ? relations[key as keyof typeof relations] : "RELATES_TO";
}

export function graphMirrorName(runId: string, graph: DomainGraph) {
  const digest = createHash("sha256").update(JSON.stringify([runId, graph])).digest("hex");
  return `tf4dg_${digest.slice(0, 48)}`;
}

async function graphIdentities(db: Client, names: string[]) {
  const { rows } = await db.query<{ name: string; state: "valid" | "missing" | "inconsistent" }>(`
    SELECT name, tf4_age.mirror_state(name) AS state
    FROM unnest($1::text[]) WITH ORDINALITY AS names(name, position)
    ORDER BY position`, [names]);
  return rows;
}

async function createMirror(db: Client, base: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [base]);
  const names = Array.from({ length: 32 }, (_, i) => i ? `${base}_${i}` : base);
  const rows = await graphIdentities(db, names);
  if (rows.some(row => row.state === "valid")) return;
  const name = rows.find(row => row.state === "missing")?.name;
  if (!name) throw new Error("No unused AGE graph name is available for this snapshot.");
  const { rows: [provisioned] } = await db.query<{ created: boolean }>("SELECT tf4_age.provision_mirror($1) AS created", [name]);
  if (provisioned?.created) return name;
}

/** Returns mirror Graph. */
export async function mirrorGraph(db: Client, runId: string, graph: DomainGraph) {
  // Calling an AGE type function initializes its session hook without privileged LOAD.
  await db.query("SELECT ag_catalog.agtype_in('null')");
  await db.query("SET LOCAL search_path = ag_catalog, public");
  const name = await createMirror(db, graphMirrorName(runId, graph));
  if (!name || !graph.nodes.length) return;
  await db.query(`SELECT * FROM ag_catalog.cypher('${name}', $$
    UNWIND $vertices AS vertex
    CREATE (:DomainVertex {run_id: $runId, id: vertex.id, kind: vertex.kind, name: vertex.name, source: vertex.source})
  $$, $1) AS (result ag_catalog.agtype)`, [JSON.stringify({ runId,
    vertices: graph.nodes.map(node => ({ ...node, source: node.source ?? null })) })]);
  for (const type of [...Object.values(relations), "RELATES_TO"] as const) {
    const links = graph.links.filter(link => relationType(link.label) === type);
    if (!links.length) continue;
    await db.query(`SELECT * FROM ag_catalog.cypher('${name}', $$
      UNWIND $links AS link
      MATCH (origin:DomainVertex), (target:DomainVertex)
      WHERE origin.run_id = $runId AND target.run_id = $runId AND origin.id = link.from AND target.id = link.to
      CREATE (origin)-[:${type} {name: link.label}]->(target)
    $$, $1) AS (result ag_catalog.agtype)`, [JSON.stringify({ runId, links })]);
  }
}
