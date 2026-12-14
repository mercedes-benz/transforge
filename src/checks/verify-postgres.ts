// Implements verify postgres.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { seedFailure } from "./deployment-failure.ts";
import { summarizeSeedRows } from "./legacy-seed-export.ts";
import { observedSchema } from "./legacy-torque-schema.ts";
import { runSeedSnapshot, seedInsert } from "./seed-sql.ts";
import type { VerifyNamespace } from "./verify-kind.ts";

/** Defines postgres Job. */
export const postgresJob = "verifier-postgres";
/** Defines postgres Script. */
export const postgresScript = `exec docker-entrypoint.sh postgres -c listen_addresses='*' -c max_connections=32`;
/** Defines postgres Env. */
export const postgresEnv = { PGDATA: "/work/data", POSTGRES_DB: "parity", POSTGRES_USER: "verifier" };
const psql = (cluster: VerifyNamespace, pod: string, sql: string) => cluster.exec(pod,
  ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-h", "/var/run/postgresql", "-U", "verifier", "-d", "parity"], Buffer.from(sql));
const scalar = z.union([z.string(), z.number().refine(Number.isSafeInteger), z.boolean(), z.null()]);
const snapshots = z.strictObject({ schema: observedSchema, history: z.array(z.strictObject({
  version: z.string(), checksum: z.number().int(), success: z.literal(true),
})).min(1), data: z.array(z.strictObject({ table: z.string(), row: z.record(z.string(), scalar).nullable() })).max(100_000) });

/** Prepare Postgres. */
export async function preparePostgres(cluster: VerifyNamespace, pod: string, migration: string, app: string) {
  if (![migration, app].every(value => /^[a-f0-9]{64}$/.test(value))) throw new Error("Invalid fixture credential.");
  await cluster.exec(pod, ["sh", "-ec",
    "for i in $(seq 1 60); do pg_isready -q -h 127.0.0.1 -U verifier -d parity && exit 0; sleep 1; done; exit 1"]);
  await psql(cluster, pod, `
    CREATE ROLE tf4_migration LOGIN PASSWORD '${migration}';
    CREATE ROLE tf4_candidate LOGIN PASSWORD '${app}';
    REVOKE CONNECT, TEMP ON DATABASE parity FROM PUBLIC;
    GRANT CONNECT ON DATABASE parity TO tf4_migration, tf4_candidate;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    GRANT USAGE, CREATE ON SCHEMA public TO tf4_migration;
    GRANT USAGE ON SCHEMA public TO tf4_candidate;
  `);
}

/** Loads reviewed sanitized seed rows into empty migrated tables before freezing. */
export async function seedFromExport(cluster: VerifyNamespace, pod: string, runDir: string,
  seedDir = process.env.TF4_VERIFY_SEED_DIR) {
  const snapshot = await runSeedSnapshot(runDir, seedDir);
  if (!snapshot) return;
  const existing = (await psql(cluster, pod, `
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname<>'flyway_schema_history';
  `)).toString().trim().split("\n").filter(Boolean);
  const byUpper = new Map(existing.map(name => [name.toUpperCase(), name]));
  const statements = ["BEGIN;", "SET LOCAL session_replication_role = replica;"], seeded: string[] = [];
  for (const { table, rows } of snapshot.tables) {
    const relname = byUpper.get(table.toUpperCase());
    if (!relname || !rows.length || !/^[a-z0-9_]+$/i.test(relname)) continue;
    const count = Number((await psql(cluster, pod, `SELECT count(*) FROM public."${relname}";`)).toString().trim());
    if (count > 0) continue;
    statements.push(seedInsert(relname, rows));
    seeded.push(relname);
  }
  statements.push("COMMIT;");
  if (statements.length > 3) await psql(cluster, pod, statements.join("\n")).catch(error => { throw seedFailure(error, seeded); });
}

/** Returns freeze Postgres. */
export async function freezePostgres(cluster: VerifyNamespace, pod: string) {
  await psql(cluster, pod, `
    ALTER ROLE tf4_migration NOLOGIN;
    REVOKE CREATE ON SCHEMA public FROM tf4_migration;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tf4_candidate;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tf4_candidate;
    REVOKE ALL ON public.flyway_schema_history FROM tf4_candidate;
    REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM PUBLIC;
  `);
}

/** Returns candidate Connected. */
export async function candidateConnected(cluster: VerifyNamespace, pod: string, address: string) {
  const ip = z.ipv4().parse(address);
  const result = await psql(cluster, pod, `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
    WHERE datname='parity' AND usename='tf4_candidate' AND client_addr='${ip}'::inet);`);
  return result.toString().trim() === "t";
}

/** Returns observe Postgres. */
export async function observePostgres(cluster: VerifyNamespace, pod: string) {
  const output = (await psql(cluster, pod, `
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT coalesce(jsonb_agg(jsonb_build_object('version', version, 'checksum', checksum, 'success', success)
  ORDER BY installed_rank),'[]')
FROM public.flyway_schema_history;
WITH columns AS (
  SELECT n.oid AS namespace_id, n.nspname, c.oid, c.relname, c.relkind, a.attname, a.attnum, t.typname
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  JOIN pg_type t ON t.oid=a.atttypid
  WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_(toast|temp)'
    AND c.relkind IN ('r','p','v','m','f') AND (n.nspname,c.relname) <> ('public','flyway_schema_history')
), mapped AS (
  SELECT col.nspname, col.relname, jsonb_agg(jsonb_build_object('name',col.attname,
    'type', CASE
      WHEN col.relkind NOT IN ('r','p') THEN NULL
      WHEN col.typname IN ('text','varchar','bpchar') THEN 'text'
      WHEN col.typname='numeric' THEN 'decimal'
      WHEN col.typname IN ('int2','int4','int8') THEN 'integer'
      WHEN col.typname IN ('date','timestamp','timestamptz') THEN 'temporal'
      WHEN col.typname='bool' THEN 'boolean' WHEN col.typname='bytea' THEN 'binary'
      ELSE NULL END,
    'primary', EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid=col.oid AND k.contype='p' AND col.attnum=ANY(k.conkey)))
    || coalesce((SELECT jsonb_build_object('foreign', jsonb_build_object('table', target.relname, 'column', attr.attname))
      FROM pg_constraint k JOIN pg_class target ON target.oid=k.confrelid
      JOIN pg_attribute attr ON attr.attrelid=target.oid AND attr.attnum=k.confkey[array_position(k.conkey,col.attnum)]
      WHERE k.conrelid=col.oid AND k.contype='f' AND col.attnum=ANY(k.conkey) AND target.relnamespace=col.namespace_id
    ), (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid=col.oid AND k.contype='f' AND col.attnum=ANY(k.conkey))
      THEN '{"foreign":null}'::jsonb ELSE '{}'::jsonb END))
    ORDER BY col.attnum) AS cols FROM columns col GROUP BY col.nspname,col.relname
)
SELECT coalesce(jsonb_agg(jsonb_build_object(
  'name', CASE WHEN nspname='public' THEN relname ELSE nspname||'.'||relname END, 'columns', cols)
  ORDER BY nspname,relname),'[]') FROM mapped;
SELECT format($q$SELECT jsonb_build_object('table', %L, 'row', row_data)
  FROM (SELECT (SELECT jsonb_object_agg(e.key, CASE
      WHEN a.atttypid='numeric'::regtype AND jsonb_typeof(e.value)='number' THEN to_jsonb(e.value #>> '{}')
      WHEN a.atttypid IN ('timestamp'::regtype,'timestamptz'::regtype) AND jsonb_typeof(e.value)='string'
        THEN to_jsonb(regexp_replace(e.value #>> '{}', '^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2}:[0-9]{2})', '\\1 \\2'))
      ELSE e.value END)
    FROM jsonb_each(to_jsonb(t)) e JOIN pg_attribute a ON a.attname=e.key AND a.attrelid=%L::regclass) AS row_data
    FROM %I.%I t LIMIT 100001) row_samples
  UNION ALL SELECT jsonb_build_object('table', %L, 'row', NULL)$q$, c.relname, format('%I.%I',n.nspname,c.relname),
    n.nspname,c.relname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname<>'flyway_schema_history'
ORDER BY c.relname
\\gexec
COMMIT;
`)).toString().trim().split("\n").map(line => JSON.parse(line) as unknown);
  const parsed = snapshots.parse({ history: output[0], schema: output[1], data: output.slice(2) });
  const rows = new Map<string, Record<string, z.infer<typeof scalar>>[]>();
  for (const { table, row } of parsed.data) {
    if (!rows.has(table)) rows.set(table, []);
    if (row) rows.get(table)!.push(row);
  }
  return { observedSchema: parsed.schema, history: parsed.history,
    candidateSeed: [...rows].map(([table, rows]) => summarizeSeedRows(table, rows)) };
}
