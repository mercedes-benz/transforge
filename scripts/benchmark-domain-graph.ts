// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { PostgresGraph } from "../modules/graph-domain-builder/index.ts";

const connection = process.env.TF4_GRAPH_BENCH_DATABASE_URL;
if (!connection) throw new Error("Set TF4_GRAPH_BENCH_DATABASE_URL to a disposable, migrated local benchmark database.");
const url = new URL(connection);
if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !url.port ||
    !/^\/tf4_[a-z0-9_]*bench$/.test(url.pathname) || url.search || url.hash)
  throw new Error("The graph benchmark requires a dedicated loopback benchmark database.");
const db = new Client({ connectionString: connection, connectionTimeoutMillis: 5_000, query_timeout: 30_000 });
const store = new PostgresGraph(connection);
const percentile = (values: number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  const at = (p: number) => Number(sorted[Math.ceil(p * sorted.length) - 1]!.toFixed(2));
  return { samples: values.length, p50ms: at(0.50), p95ms: at(0.95) };
};
async function time(action: () => Promise<unknown>) {
  const start = performance.now();
  await action();
  return performance.now() - start;
}
async function batches<T>(values: T[], action: (value: T) => Promise<number>) {
  const results: number[] = [];
  for (let offset = 0; offset < values.length; offset += 4)
    results.push(...await Promise.all(values.slice(offset, offset + 4).map(action)));
  return percentile(results);
}

await db.connect();
try {
  const before = await db.query<{ snapshots: number; mirrors: number }>(`SELECT
    (SELECT count(*)::int FROM public.tf4_domain_graphs) AS snapshots,
    (SELECT count(*)::int FROM ag_catalog.ag_graph) AS mirrors`);
  if (before.rows[0]?.snapshots !== 0 || before.rows[0]?.mirrors !== 0)
    throw new Error("The graph benchmark requires an empty database.");
  for (const [size, runs] of [[128, 12], [512, 24]] as const) {
    const nodes = Array.from({ length: size }, (_, index) => ({ id: `fixture-${index}`, kind: "table", name: `Fixture ${index}` }));
    const links = nodes.flatMap((node, index) => [1, 5].map(distance =>
      ({ from: node.id, to: nodes[(index + distance) % nodes.length]!.id, label: "reads table" })));
    const sample = { nodes, links };
    const ids = Array.from({ length: runs }, (_, index) => `bench-${size}-${index}`);
    const write = await batches(ids, id => time(() => store.save(id, sample)));
    const reuse = await batches(ids, id => time(() => store.save(id, sample)));
    const load = await batches([...ids, ...ids, ...ids, ...ids], id => time(async () => {
      const result = await store.load(id);
      if (result.nodes.length !== size || result.links.length !== links.length) throw new Error("Invalid benchmark snapshot.");
    }));
    const footprint = await db.query(`SELECT (SELECT count(*)::int FROM public.tf4_domain_graphs) AS snapshots,
      (SELECT count(*)::int FROM ag_catalog.ag_graph) AS mirrors,
      pg_total_relation_size('public.tf4_domain_graphs')::int AS snapshot_bytes,
      coalesce((SELECT sum(pg_total_relation_size(c.oid))::int FROM pg_class c
        JOIN ag_catalog.ag_graph g ON g.namespace = c.relnamespace WHERE c.relkind = 'r'), 0) AS mirror_bytes`);
    console.log(JSON.stringify({ nodes: size, links: links.length, runs, write, reuse, load, ...footprint.rows[0] }));
  }
  await db.query("ANALYZE public.tf4_domain_graphs");
  const explain = await db.query<{ "QUERY PLAN": string }>(
    "EXPLAIN (ANALYZE, BUFFERS) SELECT snapshot FROM public.tf4_domain_graphs WHERE run_id = $1", ["bench-512-0"]);
  for (const line of explain.rows) console.log(line["QUERY PLAN"]);
} finally { await db.end(); }
