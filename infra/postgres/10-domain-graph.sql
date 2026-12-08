-- Implements 10 domain graph.
-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
\set ON_ERROR_STOP on
BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS age;
LOAD 'age';
SET LOCAL search_path = ag_catalog, public;
SELECT create_graph('tf4_domain_graph')
WHERE NOT EXISTS (SELECT 1 FROM ag_graph WHERE name = 'tf4_domain_graph');
SELECT create_vlabel('tf4_domain_graph', 'DomainVertex')
WHERE NOT EXISTS (
  SELECT 1 FROM ag_label l JOIN ag_graph g ON g.graphid = l.graph
  WHERE g.name = 'tf4_domain_graph' AND l.name = 'DomainVertex'
);
SELECT create_elabel('tf4_domain_graph', edge.label::cstring)
FROM (VALUES ('CALLS'), ('READS_TABLE'), ('MUTATES_STATE'), ('PROTECTED_BY_ROLE'), ('RELATES_TO')) edge(label)
WHERE NOT EXISTS (
  SELECT 1 FROM ag_label l JOIN ag_graph g ON g.graphid = l.graph
  WHERE g.name = 'tf4_domain_graph' AND l.name = edge.label::name
);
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
