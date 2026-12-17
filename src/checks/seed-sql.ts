// Builds seed SQL from the reviewed sanitized export shared by verification and preview deployment.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readSeedSnapshot } from "./legacy-seed-export.ts";

const exportRef = z.object({ path: z.string(), sha256: z.string() });
const seedTag = "tf4seed", blockTag = "tf4do";
type SeedRow = Record<string, string | number | boolean | null>;
type Snapshot = NonNullable<Awaited<ReturnType<typeof readSeedSnapshot>>>;

/** Resolves the reviewed sanitized export recorded for a run and reads it from the seed directory. */
export async function runSeedSnapshot(runDir: string, seedDir = process.env.TF4_VERIFY_SEED_DIR) {
  if (!seedDir) return;
  const review = await readFile(path.join(runDir, "receipts/live-recovery-review.json"), "utf8").then(JSON.parse, () => undefined);
  const decisions = review?.plan?.decisions ??
    (await readFile(path.join(runDir, "receipts/operator-decisions-0.json"), "utf8").then(JSON.parse, () => undefined))?.decisions;
  const parsedRef = exportRef.safeParse(decisions?.database?.sanitizedExport);
  if (!parsedRef.success) return;
  return readSeedSnapshot(seedDir, parsedRef.data).catch(() => undefined);
}

/** Serializes rows with lower-case column names as a dollar-quoted jsonb literal. */
export function seedPayload(rows: readonly SeedRow[], tags: readonly string[] = [seedTag]) {
  const json = JSON.stringify(rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]))));
  if (tags.some(tag => json.includes(tag))) throw new Error("Invalid seed payload delimiter.");
  return `$${seedTag}$${json}$${seedTag}$::jsonb`;
}

/** Inserts rows into an existing table. */
export function seedInsert(relname: string, rows: readonly SeedRow[]) {
  return `INSERT INTO public."${relname}" OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(null::public."${relname}", ${seedPayload(rows)});`;
}

function guardedBlock(table: string, rows: readonly SeedRow[]) {
  const payload = seedPayload(rows, [seedTag, blockTag]);
  return `DO $${blockTag}$
DECLARE target text; n bigint;
BEGIN
  SELECT c.relname INTO target FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> 'flyway_schema_history' AND upper(c.relname) = upper('${table}') LIMIT 1;
  IF target IS NOT NULL AND to_regclass(format('public.%I', target)) IS NOT NULL THEN
    EXECUTE format('SELECT count(*) FROM public.%I', target) INTO n;
    IF n = 0 THEN
      EXECUTE format('INSERT INTO public.%I OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(null::public.%I, %L::jsonb)', target, target, ${payload.replace(/::jsonb$/, "")});
    END IF;
  END IF;
END $${blockTag}$;`;
}

/** Seeds only migrated tables that exist and are still empty, without firing constraint triggers. */
export function guardedSeedSql(snapshot: Pick<Snapshot, "tables">) {
  const blocks = snapshot.tables.filter(({ rows }) => rows.length).map(({ table, rows }) => guardedBlock(table, rows));
  return blocks.length ? ["BEGIN;", "SET LOCAL session_replication_role = replica;", ...blocks, "COMMIT;"].join("\n") : "";
}
