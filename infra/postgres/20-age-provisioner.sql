-- Provisions immutable AGE mirrors without runtime DDL.
-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tf4_age_provisioner') THEN
    CREATE ROLE tf4_age_provisioner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'tf4_app') THEN
    IF has_database_privilege('tf4_app', current_database(), 'CREATE') OR
       has_table_privilege('tf4_app', 'ag_catalog.ag_graph', 'SELECT') THEN
      RAISE EXCEPTION 'The AGE worker must not have database CREATE or direct graph catalog access.';
    END IF;
  END IF;
END
$$;
SELECT format('GRANT CREATE ON DATABASE %I TO tf4_age_provisioner', current_database()) \gexec
GRANT USAGE ON SCHEMA ag_catalog TO tf4_age_provisioner;
GRANT SELECT ON ag_catalog.ag_graph TO tf4_age_provisioner;
GRANT EXECUTE ON FUNCTION ag_catalog.create_graph(name), ag_catalog.create_vlabel(cstring, cstring),
  ag_catalog.create_elabel(cstring, cstring) TO tf4_age_provisioner;
CREATE SCHEMA IF NOT EXISTS tf4_age AUTHORIZATION tf4_age_provisioner;

CREATE OR REPLACE FUNCTION tf4_age.mirror_state(graph_name text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ag_catalog, pg_temp
AS $$
BEGIN
  IF graph_name IS NULL OR graph_name COLLATE "C" !~ '^tf4dg_[a-f0-9]{48}(_([1-9]|[12][0-9]|3[01]))?$' THEN
    RAISE EXCEPTION 'Invalid AGE mirror name.' USING ERRCODE = '22023';
  END IF;
  RETURN (
    SELECT CASE
      WHEN g.graphid = n.oid AND g.namespace::oid = n.oid THEN 'valid'
      WHEN g.name IS NOT NULL OR n.oid IS NOT NULL THEN 'inconsistent'
      ELSE 'missing'
    END
    FROM (SELECT graph_name::name AS name) candidate
    LEFT JOIN ag_catalog.ag_graph g USING (name)
    LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = candidate.name
  );
END
$$;

CREATE OR REPLACE FUNCTION tf4_age.provision_mirror(graph_name text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ag_catalog, pg_temp
AS $$
DECLARE
  label text;
BEGIN
  PERFORM tf4_age.mirror_state(graph_name);
  PERFORM pg_advisory_xact_lock(hashtextextended(graph_name, 0));
  CASE tf4_age.mirror_state(graph_name)
    WHEN 'valid' THEN RETURN false;
    WHEN 'inconsistent' THEN RAISE EXCEPTION 'AGE mirror name is occupied by an inconsistent graph.';
    ELSE NULL;
  END CASE;

  PERFORM ag_catalog.create_graph(graph_name::name);
  IF tf4_age.mirror_state(graph_name) <> 'valid' THEN
    RAISE EXCEPTION 'AGE created a graph with an inconsistent catalog identity.';
  END IF;
  PERFORM ag_catalog.create_vlabel(graph_name::cstring, 'DomainVertex');
  FOREACH label IN ARRAY ARRAY['CALLS', 'READS_TABLE', 'MUTATES_STATE', 'PROTECTED_BY_ROLE', 'RELATES_TO'] LOOP
    PERFORM ag_catalog.create_elabel(graph_name::cstring, label::cstring);
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'tf4_app') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO tf4_app', graph_name);
    EXECUTE format('GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA %I TO tf4_app', graph_name);
    EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO tf4_app', graph_name);
  END IF;
  RETURN true;
END
$$;

ALTER FUNCTION tf4_age.mirror_state(text) OWNER TO tf4_age_provisioner;
ALTER FUNCTION tf4_age.provision_mirror(text) OWNER TO tf4_age_provisioner;
REVOKE ALL ON SCHEMA tf4_age FROM PUBLIC;
REVOKE ALL ON FUNCTION tf4_age.mirror_state(text), tf4_age.provision_mirror(text) FROM PUBLIC;
SELECT 'GRANT USAGE ON SCHEMA tf4_age TO tf4_app;'
       'GRANT EXECUTE ON FUNCTION tf4_age.mirror_state(text), tf4_age.provision_mirror(text) TO tf4_app;'
WHERE EXISTS (SELECT FROM pg_roles WHERE rolname = 'tf4_app') \gexec
COMMIT;
