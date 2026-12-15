-- Grants application access without ownership or DDL to the runtime login.
-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
BEGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT USAGE ON SCHEMA %I TO tf4_app', nspname)
FROM pg_namespace WHERE nspname IN ('dbos', 'ag_catalog', 'tf4_domain_graph') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO tf4_app', nspname)
FROM pg_namespace WHERE nspname IN ('dbos', 'tf4_domain_graph') \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO tf4_app', nspname)
FROM pg_namespace WHERE nspname IN ('dbos', 'tf4_domain_graph') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO tf4_app', relname)
FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
  AND starts_with(relname, 'tf4_') AND relname NOT IN ('tf4_projects', 'tf4_playbooks', 'tf4_playbook_revisions', 'tf4_project_parity_thresholds') \gexec
SELECT 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA dbos TO tf4_app'
WHERE EXISTS (SELECT FROM pg_namespace WHERE nspname = 'dbos') \gexec
COMMIT;
