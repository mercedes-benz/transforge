<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Local multi-run graph benchmark

The benchmark used a fresh loopback-only container of the repository's
PostgreSQL 16.4 / Apache AGE 1.6.0 / pgvector 0.8.2 image. It ran against a
dedicated migrated database, separate from the DBOS test database and the
default Compose database. It used synthetic ring graphs with two outgoing
links per node, four concurrent requests, and Node 22.20.0. Timings are
end-to-end (including connection establishment and validation); these are
single-host observations, not performance targets.

| New runs | Nodes / links per run | New snapshot + AGE p50 / p95 | Identical save p50 / p95 | Snapshot load p50 / p95 |
|---:|---:|---:|---:|---:|
| 12 | 128 / 256 | 65.35 / 96.62 ms | 14.92 / 16.23 ms | 8.69 / 14.64 ms |
| 24 | 512 / 1,024 | 95.28 / 123.02 ms | 25.82 / 29.95 ms | 14.40 / 21.81 ms |

Each write metric has one sample per run; the load metric has four per run.
After both batches, there were 36 snapshot rows and 36 AGE mirrors. PostgreSQL
reported 761,856 bytes for the snapshot relation (including indexes and TOAST)
and 9,240,576 bytes summed across AGE mirror tables (including their indexes).
The latter excludes shared catalogs and mirror sequences.

After `ANALYZE`, a point read used a one-buffer sequential scan on the
36-row snapshot table: 0.072 ms planning and 0.011 ms execution server-side.
The plan is expected for a small relation and does not justify a new index
or partition migration. Mirror storage dominates this workload; the next
measurement should look at retention and repeated changed revisions before
altering storage. This run did not measure large traversal queries, remote
latency, embeddings, long-lived table bloat, or production workloads.

To reproduce, provision a fresh local database with the two existing
`infra/postgres` migrations and a name such as `tf4_graph_bench`. Export
`TF4_GRAPH_BENCH_DATABASE_URL` for that disposable database and run:

```sh
node --import tsx scripts/benchmark-domain-graph.ts
```

The script refuses non-loopback, non-benchmark or nonempty databases and
leaves the synthetic rows in place for inspection. Discard the dedicated
database when done. No schema or runtime query changes were made.
