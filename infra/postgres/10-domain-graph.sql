-- Implements 10 domain graph.
-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
\set ON_ERROR_STOP on
BEGIN;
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
