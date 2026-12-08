<!-- Documents domain graph. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Local hybrid domain graph

`infra/compose.yaml` builds the PostgreSQL 16.4 image for linux/amd64 from pinned inputs: the official Apache AGE 1.6.0 PG16 release archive and pgvector 0.8.2. Fresh databases initialize `tf4_domain_graph` and `public.tf4_domain_graphs` automatically. Each graph save updates the AGE graph and the existing JSON snapshot in one transaction. Relationships have the declared structural labels; old or unknown labels are retained as `RELATES_TO` with their original names.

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
   ```

3. Mirror existing snapshots without running workflows:

   ```sh
   node --import tsx --input-type=module -e 'import { PostgresGraph } from "./modules/graph-domain-builder/index.ts"; import { defaultDatabaseUrl } from "./src/esb/dbos.ts"; console.log("Snapshots mirrored:", await new PostgresGraph(defaultDatabaseUrl).backfill());'
   ```

4. Compare the DBOS table counts and workflow status counts against the pre-cutover values. Verify the extensions and that embeddings are still null.
5. To roll back, stop the new container, then start `postgres:16.4` with the pre-migration rollback volume mounted at `/var/lib/postgresql/data` and port `127.0.0.1:54329` mapped to 5432. Do not reuse the migrated volume with the old image. The rollback volume contains only pre-cutover data; preserve the migrated volume separately if it has received subsequent writes.

Use a freshly initialized **isolated** database for the AGE test: set `TF4_DATABASE_URL` to its URL and run `TF4_AGE=1 npm test`.
