// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../database-connection.ts";
import { z } from "zod";
import { mirrorGraph } from "./age.ts";
import { graphText, vectorLiteral, type Embed, type Embedding } from "./embedding.ts";

const label = z.string().min(1).max(240);
const node = z.object({ id: label, kind: label, name: label, source: label.optional() });
const link = z.object({ from: label, to: label, label });
/** Defines graph Schema. */
export const graphSchema = z.object({ nodes: z.array(node).max(10_000), links: z.array(link).max(25_000) }).superRefine((graph, ctx) => {
  const ids = new Set(graph.nodes.map(entry => entry.id));
  if (ids.size !== graph.nodes.length) ctx.addIssue({ code: "custom", message: "Duplicate graph node ID." });
  if (graph.links.some(edge => !ids.has(edge.from) || !ids.has(edge.to))) ctx.addIssue({ code: "custom", message: "Dangling graph edge." });
});
/** Describes domain Graph. */
export type DomainGraph = z.infer<typeof graphSchema>;

type Change = { op: string; file: string; id: string; attributes: Record<string, string> };
/** Build Schema Graph. */
export function buildSchemaGraph(changes: Change[]): DomainGraph {
  return projectSchemaGraph(changes).graph;
}

export function projectSchemaGraph<T extends Change>(changes: T[]) {
  const tables = new Map<string, T>();
  const keys: { from: string; to: string; name?: string; evidence: T }[] = [];
  const unresolved: T[] = [];
  for (const change of changes) {
    const { tableName, oldTableName, newTableName, baseTableName, referencedTableName, constraintName } = change.attributes;
    if (change.op === "createTable" && tableName && !tables.has(tableName)) tables.set(tableName, change);
    else if (change.op === "renameTable" && oldTableName && newTableName && tables.has(oldTableName) && !tables.has(newTableName)) {
      tables.delete(oldTableName);
      tables.set(newTableName, change);
      for (const key of keys) {
        if (key.from === oldTableName) key.from = newTableName;
        if (key.to === oldTableName) key.to = newTableName;
      }
    } else if (change.op === "dropTable" && tableName && tables.delete(tableName)) {
      for (let i = keys.length - 1; i >= 0; i--) {
        if (keys[i]!.from === tableName || keys[i]!.to === tableName) keys.splice(i, 1);
      }
    } else if (change.op === "addForeignKeyConstraint" && baseTableName && referencedTableName &&
      tables.has(baseTableName) && tables.has(referencedTableName)) {
      keys.push({ from: baseTableName, to: referencedTableName, name: constraintName, evidence: change });
    } else if (change.op === "dropForeignKeyConstraint" && baseTableName && constraintName) {
      const index = keys.findIndex(key => key.from === baseTableName && key.name === constraintName);
      if (index < 0) unresolved.push(change);
      else keys.splice(index, 1);
    } else unresolved.push(change);
  }
  const nodes = [...tables].map(([name, change]) => ({ id: name, kind: "legacy-table", name, source: `${change.file}#${change.id}` }));
  const links = keys.map(({ from, to }) => ({ from, to, label: "foreign key" }));
  return { graph: graphSchema.parse({ nodes, links }), keys, unresolved };
}

/** Implements the postgres Graph. */
export class PostgresGraph {
  constructor(private readonly connectionString: string) {}

  private async query<T>(run: (db: Client) => Promise<T>) {
    const db = new Client({ ...databaseConnection(this.connectionString), ...databaseLimits() });
    await db.connect();
    try { return await run(db); } finally { await db.end(); }
  }

  private async writeSnapshot(runId: string, graph: DomainGraph, finish: "COMMIT" | "ROLLBACK") {
    const snapshot = graphSchema.parse(graph);
    await this.query(async db => {
      await db.query("BEGIN");
      try {
        await db.query(`INSERT INTO public.tf4_domain_graphs(run_id, snapshot) VALUES ($1, $2)
          ON CONFLICT (run_id) DO UPDATE SET snapshot = EXCLUDED.snapshot,
          embedding = CASE WHEN tf4_domain_graphs.snapshot = EXCLUDED.snapshot THEN tf4_domain_graphs.embedding END,
          embedding_model = CASE WHEN tf4_domain_graphs.snapshot = EXCLUDED.snapshot THEN tf4_domain_graphs.embedding_model END`,
        [runId, JSON.stringify(snapshot)]);
        await mirrorGraph(db, runId, snapshot);
        await db.query(finish);
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });
  }

  save(runId: string, graph: DomainGraph) {
    return this.writeSnapshot(runId, graph, "COMMIT");
  }

  verifyWrite(runId: string, graph: DomainGraph) {
    return this.writeSnapshot(runId, graph, "ROLLBACK");
  }

  load(runId: string): Promise<DomainGraph> {
    return this.query(async db => {
      const { rows } = await db.query<{ snapshot: unknown }>("SELECT snapshot FROM public.tf4_domain_graphs WHERE run_id = $1", [runId]);
      if (!rows[0]) throw new Error("No graph snapshot recorded for this run.");
      return graphSchema.parse(rows[0].snapshot);
    });
  }

  async backfillEmbeddings(embed: Embed, model?: string, runId?: string) {
    const { rows } = await this.query(db => db.query<{ run_id: string; snapshot: unknown }>(
      `SELECT run_id, snapshot FROM public.tf4_domain_graphs
       WHERE (embedding IS NULL OR ($1::text IS NOT NULL AND embedding_model IS DISTINCT FROM $1))
       AND ($2::text IS NULL OR run_id = $2) ORDER BY run_id`, [model ?? null, runId ?? null]));
    let updated = 0;
    for (const { run_id, snapshot } of rows) {
      const embedding = await embed(graphText(graphSchema.parse(snapshot)));
      if (!embedding) continue;
      if (model !== undefined && embedding.model !== model) throw new Error("Unexpected embedding model.");
      const { rowCount } = await this.query(db => db.query(
        `UPDATE public.tf4_domain_graphs SET embedding = $1::public.vector, embedding_model = $2
         WHERE run_id = $3 AND snapshot = $4::jsonb
         AND (embedding IS NULL OR ($5::text IS NOT NULL AND embedding_model IS DISTINCT FROM $5))`,
        [vectorLiteral(embedding.values), embedding.model, run_id, JSON.stringify(snapshot), model ?? null]));
      updated += rowCount ?? 0;
    }
    return updated;
  }

  similar(embedding: Embedding, limit = 10) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid similarity result limit.");
    const vector = vectorLiteral(embedding.values);
    const dimensions = embedding.values.length;
    const distance = dimensions === 1536 ? "embedding::public.vector(1536) OPERATOR(public.<=>) $1::public.vector(1536)"
      : dimensions === 3072 ? "embedding::public.halfvec(3072) OPERATOR(public.<=>) $1::public.halfvec(3072)"
        : "embedding OPERATOR(public.<=>) $1::public.vector";
    return this.query(async db => (await db.query<{ run_id: string; similarity: number }>(
      `SELECT run_id, 1 - (${distance}) AS similarity FROM public.tf4_domain_graphs
       WHERE embedding_model = $2 AND public.vector_dims(embedding) = $3
       ORDER BY ${distance} LIMIT $4`, [vector, embedding.model, dimensions, limit])).rows);
  }

  backfill() {
    return this.query(async db => {
      await db.query("BEGIN");
      try {
        const { rows } = await db.query<{ run_id: string; snapshot: unknown }>(
          "SELECT run_id, snapshot FROM public.tf4_domain_graphs ORDER BY run_id FOR UPDATE");
        for (const row of rows) await mirrorGraph(db, row.run_id, graphSchema.parse(row.snapshot));
        await db.query("COMMIT");
        return rows.length;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });
  }
}
