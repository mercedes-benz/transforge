// Implements age.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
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

/** Returns mirror Graph. */
export async function mirrorGraph(db: Client, runId: string, graph: DomainGraph) {
  await db.query("LOAD 'age'");
  await db.query("SET LOCAL search_path = ag_catalog, public");
  await db.query(`SELECT * FROM ag_catalog.cypher('tf4_domain_graph', $$
    MATCH (vertex:DomainVertex {run_id: $runId}) DETACH DELETE vertex
  $$, $1) AS (result ag_catalog.agtype)`, [JSON.stringify({ runId })]);
  if (!graph.nodes.length) return;
  await db.query(`SELECT * FROM ag_catalog.cypher('tf4_domain_graph', $$
    UNWIND $vertices AS vertex
    CREATE (:DomainVertex {run_id: $runId, id: vertex.id, kind: vertex.kind, name: vertex.name, source: vertex.source})
  $$, $1) AS (result ag_catalog.agtype)`, [JSON.stringify({ runId,
    vertices: graph.nodes.map(node => ({ ...node, source: node.source ?? null })) })]);
  for (const type of [...Object.values(relations), "RELATES_TO"] as const) {
    const links = graph.links.filter(link => relationType(link.label) === type);
    if (!links.length) continue;
    await db.query(`SELECT * FROM ag_catalog.cypher('tf4_domain_graph', $$
      UNWIND $links AS link
      MATCH (origin:DomainVertex), (target:DomainVertex)
      WHERE origin.run_id = $runId AND target.run_id = $runId AND origin.id = link.from AND target.id = link.to
      CREATE (origin)-[:${type} {name: link.label}]->(target)
    $$, $1) AS (result ag_catalog.agtype)`, [JSON.stringify({ runId, links })]);
  }
}
