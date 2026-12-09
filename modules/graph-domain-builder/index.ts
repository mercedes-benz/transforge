// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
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
  const tables = new Map(changes.filter(change => change.op === "createTable" && change.attributes.tableName)
    .map(change => [change.attributes.tableName!, change]));
  const nodes = [...tables].map(([name, change]) => ({ id: name, kind: "legacy-table", name, source: `${change.file}#${change.id}` }));
  const links = changes.flatMap(change => {
    const { baseTableName, referencedTableName } = change.attributes;
    return change.op === "addForeignKeyConstraint" && baseTableName && referencedTableName && tables.has(baseTableName) && tables.has(referencedTableName)
      ? [{ from: baseTableName, to: referencedTableName, label: "foreign key" }] : [];
  });
  return graphSchema.parse({ nodes, links });
}

/** Implements the postgres Graph. */
export class PostgresGraph {
  constructor(private readonly connectionString: string) {}

  private async query<T>(run: (db: Client) => Promise<T>) {
    const db = new Client({ connectionString: this.connectionString, connectionTimeoutMillis: 5_000, query_timeout: 30_000 });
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
