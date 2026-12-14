-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
-- SPDX-License-Identifier: EPL-2.0
CREATE OR REPLACE PROCEDURE pg_temp.tf4_partition_run_tables(rollback boolean)
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target record;
  source_oid regclass;
  old_name text;
  source_kind "char";
  constraint_row record;
  source_count bigint;
  destination_count bigint;
  part int;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  FOREACH source_oid IN ARRAY ARRAY[
    to_regclass('public.tf4_domain_graphs'), to_regclass('dbos.operation_outputs'), to_regclass('dbos.workflow_events')
  ] LOOP
    IF source_oid IS NULL THEN RAISE EXCEPTION 'Initialize the graph and DBOS schemas before partitioning.'; END IF;
  END LOOP;
  FOR target IN SELECT * FROM (VALUES ('public', 'tf4_domain_graphs', 'run_id'),
    ('dbos', 'operation_outputs', 'workflow_uuid'), ('dbos', 'workflow_events', 'workflow_uuid')) AS t(schema_name, name, key)
  LOOP
    EXECUTE format('LOCK TABLE %I.%I IN ACCESS EXCLUSIVE MODE', target.schema_name, target.name);
    source_oid := to_regclass(format('%I.%I', target.schema_name, target.name));
    SELECT relkind INTO source_kind FROM pg_class WHERE oid = source_oid;
    IF (rollback AND source_kind <> 'p') OR (NOT rollback AND source_kind <> 'r') THEN
      RAISE EXCEPTION 'Unexpected table type for %', source_oid;
    END IF;
    IF EXISTS (SELECT FROM pg_class WHERE oid = source_oid AND
        (relrowsecurity OR relacl IS NOT NULL OR relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user)))
      OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid = source_oid AND NOT tgisinternal)
      OR EXISTS (SELECT FROM pg_constraint WHERE confrelid = source_oid)
      OR EXISTS (SELECT FROM pg_publication_rel WHERE prrelid = source_oid)
    THEN
      RAISE EXCEPTION 'Cannot safely replace %: custom ownership, grants, triggers, RLS, incoming FKs, or publication', source_oid;
    END IF;
    old_name := target.name || '_tf4_old';
    EXECUTE format('ALTER TABLE %I.%I RENAME TO %I', target.schema_name, target.name, old_name);
    EXECUTE format('CREATE TABLE %I.%I (LIKE %I.%I INCLUDING ALL)%s',
      target.schema_name, target.name, target.schema_name, old_name,
      CASE WHEN rollback THEN '' ELSE format(' PARTITION BY HASH (%I)', target.key) END);
    FOR constraint_row IN SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = source_oid AND contype = 'f'
    LOOP
      EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s',
        target.schema_name, target.name, constraint_row.conname, constraint_row.definition);
    END LOOP;
    IF NOT rollback THEN
      FOR part IN 0..7 LOOP
        EXECUTE format('CREATE TABLE %I.%I PARTITION OF %I.%I FOR VALUES WITH (MODULUS 8, REMAINDER %s)',
          target.schema_name, target.name || '_tf4_p' || part, target.schema_name, target.name, part);
      END LOOP;
    END IF;
    EXECUTE format('INSERT INTO %I.%I SELECT * FROM %I.%I',
      target.schema_name, target.name, target.schema_name, old_name);
    GET DIAGNOSTICS destination_count = ROW_COUNT;
    EXECUTE format('SELECT count(*) FROM %I.%I', target.schema_name, old_name) INTO source_count;
    IF source_count <> destination_count THEN RAISE EXCEPTION 'Row count changed for %', source_oid; END IF;
    EXECUTE format('DROP TABLE %I.%I', target.schema_name, old_name);
  END LOOP;
END
$$;
