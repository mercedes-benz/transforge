// Implements asset receipt.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { z } from "zod";
import { defaultDatabaseUrl, runtimeDatabaseMigrations } from "../esb/dbos.ts";
import { receiptAsset, type ReceiptAsset } from "./assets.ts";

async function withReceipts<T>(use: (db: Client) => Promise<T>) {
  const db = new Client({ connectionString: defaultDatabaseUrl, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    return await use(db);
  } finally { await db.end(); }
}

/** Record Run Assets. */
export function recordRunAssets(id: string, assets: ReceiptAsset[]) {
  return withReceipts(async db => {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["tf4:run-asset-receipts"]);
    if (runtimeDatabaseMigrations()) await db.query(`CREATE TABLE IF NOT EXISTS public.tf4_run_asset_receipts (
      run_id text PRIMARY KEY, assets jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query("INSERT INTO public.tf4_run_asset_receipts (run_id, assets) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING",
      [id, JSON.stringify(assets)]);
    const { rows } = await db.query("SELECT assets FROM public.tf4_run_asset_receipts WHERE run_id = $1", [id]);
    await db.query("COMMIT");
    return z.array(receiptAsset).parse(rows[0]?.assets);
  });
}

/** Run Asset Receipt. */
export function runAssetReceipt(id: string) {
  return withReceipts(async db => {
    const table = await db.query<{ exists: boolean }>("SELECT to_regclass('public.tf4_run_asset_receipts') IS NOT NULL AS exists");
    if (!table.rows[0]?.exists) return;
    const { rows } = await db.query("SELECT assets FROM public.tf4_run_asset_receipts WHERE run_id = $1", [id]);
    return z.array(receiptAsset).optional().parse(rows[0]?.assets);
  });
}
