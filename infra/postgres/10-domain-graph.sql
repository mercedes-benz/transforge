-- Implements 10 domain graph.
-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  allowlist text := current_setting('azure.extensions', true);
  required text;
BEGIN
  FOREACH required IN ARRAY ARRAY['age', 'vector'] LOOP
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_available_extensions WHERE name = required) THEN
      RAISE EXCEPTION 'Graph extension "%" is unavailable on this PostgreSQL server.', required
        USING HINT = 'On Flexible Server, use a PostgreSQL version and region that support the extension.';
    END IF;
    IF allowlist IS NOT NULL AND NOT EXISTS (
      SELECT FROM pg_catalog.unnest(pg_catalog.string_to_array(allowlist, ',')) AS item(extension_name)
      WHERE pg_catalog.lower(pg_catalog.btrim(extension_name)) = required
    ) THEN
      RAISE EXCEPTION 'Graph extension "%" is not allowed by azure.extensions.', required
        USING HINT = 'A Flexible Server administrator must allow-list AGE and VECTOR before migration.';
    END IF;
  END LOOP;
END
$$;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS age;
CREATE TABLE IF NOT EXISTS public.tf4_domain_graphs (
  run_id text PRIMARY KEY,
  snapshot jsonb NOT NULL
);
ALTER TABLE public.tf4_domain_graphs ADD COLUMN IF NOT EXISTS embedding public.vector;
ALTER TABLE public.tf4_domain_graphs ADD COLUMN IF NOT EXISTS embedding_model text;
CREATE INDEX IF NOT EXISTS tf4_domain_graphs_embedding_1536
  ON public.tf4_domain_graphs USING hnsw ((embedding::public.vector(1536)) public.vector_cosine_ops)
  WHERE public.vector_dims(embedding) = 1536;
CREATE INDEX IF NOT EXISTS tf4_domain_graphs_embedding_3072
  ON public.tf4_domain_graphs USING hnsw ((embedding::public.halfvec(3072)) public.halfvec_cosine_ops)
  WHERE public.vector_dims(embedding) = 3072;
COMMENT ON COLUMN public.tf4_domain_graphs.embedding IS
  'NULL until backfilled by the local trigram embedder or an approved model Job; vector_dims records the dimension.';
COMMIT;
