<!-- Documents domain graph. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Local hybrid domain graph

## Bounded domain evidence

`partitionDomainEvidence(graph, { bytes, records })` in
`modules/graph-domain-builder/domain-packets.ts` assigns every node and outgoing
link to one ordered packet, including edges that cross packet boundaries. The
manifest records the exact coverage totals and a digest per packet. Use
`readDomainPacket` with that trusted manifest and a per-request context allowance
to read just one packet and verify its digest. The default source is in memory;
the source interface also permits stores that read one packet at a time.
The JSON byte cap does not account for surrounding prompt text or model-specific
tokenization. Existing generation prompts do not consume packets automatically.

`infra/compose.yaml` builds the PostgreSQL 16.4 image for linux/amd64 from pinned inputs: the official Apache AGE 1.6.0 PG16 release archive and pgvector 0.8.2. Fresh databases initialize `public.tf4_domain_graphs` automatically. Each graph save records the JSON snapshot and creates its AGE mirror in one transaction. AGE mirror names are derived from the run ID and snapshot; saving the same snapshot reuses its validated mirror. A new run or changed snapshot gets its own mirror. The legacy shared `tf4_domain_graph` and inconsistent graph identities are left untouched. Relationships have the declared structural labels; old or unknown labels are retained as `RELATES_TO` with their original names.

**Embeddings.** Backfill and cosine search work offline with deterministic, normalized 1536-dimensional hashed trigrams. This measures lexical similarity, not semantic similarity. Each vector records its producer in `embedding_model` and its dimension in the pgvector value. Partial HNSW indexes cover 1536-dimensional and half-precision 3072-dimensional cosine searches. Search only compares embeddings from the same model and dimension.

```sh
export CODEX_EMBEDDING_MODEL=text-embedding-3-large
node --import tsx src/graph-embeddings.ts backfill
node --import tsx src/graph-embeddings.ts search "patient encounter"
```

The approved Azure deployment is `text-embedding-3-large` on the OpenAI-compatible `/embeddings` route. Build/import the embedding image with `bash images/build.sh embedding` and apply the current AgentRun XRD. The command sends only graph node kinds/names and edge labels (up to 8000 characters per request) via a short-lived Crossplane model Job using `envFrom: tf4-llm`. Azure vectors retain all 3072 dimensions in storage; the cosine index and search cast to `halfvec(3072)`. A configured deployment fails on HTTP 404 or any other request failure. Only an unset `CODEX_EMBEDDING_MODEL` uses local trigrams. A configured backfill replaces embeddings from other models, including previously stored local trigrams; unset-model backfill only fills nulls. A changed snapshot clears its existing vector, and empty snapshots remain null.

## Existing local volume

1. Take a restricted `pg_dumpall` backup outside the worktree before changing the container or volume. Restore it into a scratch container initialized with a different bootstrap role and the `postgres` database; use `psql -X -v ON_ERROR_STOP=1` so restore errors cannot be missed. Compare the DBOS counts against the source.
2. Build with `docker compose -f infra/compose.yaml build postgres`. Before cutover, confirm that no DBOS workflow is `PENDING` or `ENQUEUED`. Stop PostgreSQL and copy the existing volume to a rollback volume, preserving ownership. Start the new image using the existing database configuration. For a reused volume the Docker entrypoint does not rerun init scripts; apply the migration explicitly:

   ```sh
   docker compose -f infra/compose.yaml exec -T postgres psql -X -U tf4 -d tf4 -f /docker-entrypoint-initdb.d/10-domain-graph.sql
   docker compose -f infra/compose.yaml exec -T postgres psql -X -U tf4 -d tf4 -f /docker-entrypoint-initdb.d/20-age-provisioner.sql
   ```

3. Mirror existing snapshots without running workflows:

   ```sh
   node --import tsx --input-type=module -e 'import { PostgresGraph } from "./modules/graph-domain-builder/index.ts"; import { databaseUrlFromEnv } from "./src/esb/dbos.ts"; console.log("Snapshots mirrored:", await new PostgresGraph(databaseUrlFromEnv()).backfill());'
   ```

4. Compare the DBOS table counts and workflow status counts against the pre-cutover values. Verify the extensions and that embeddings are still null.
5. To roll back, stop the new container, then start `postgres:16.4` with the pre-migration rollback volume mounted at `/var/lib/postgresql/data` and port `127.0.0.1:54329` mapped to 5432. Do not reuse the migrated volume with the old image. The rollback volume contains only pre-cutover data; preserve the migrated volume separately if it has received subsequent writes.

The AKS `database` and `worker` deploy steps apply `infra/postgres/20-age-provisioner.sql` as the admin in `tf4_import`. The NOLOGIN provisioner owns the two AGE functions and holds database `CREATE`; `tf4_app` can invoke those functions but has neither database `CREATE` nor direct graph-catalog access. The provisioner creates labels and grants only the schema, table, and sequence access needed to populate each new mirror. It does not modify existing graphs. AGE initializes in graph-writing sessions through its installed type function without requiring permission to load libraries.

For the restricted-role AGE test, prepare a fresh **isolated** database with both PostgreSQL migrations and `infra/aks/runtime-grants.sql`. Create the restricted `tf4_app` login before applying the provisioner migration, set `TF4_DATABASE_URL` to its test database URL, and run `TF4_AGE=1 node --import tsx --test tests/domain-graph-age.test.ts`.
