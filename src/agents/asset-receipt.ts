// Implements asset receipt.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { z } from "zod";
import { artifactPointer, configuredObjectArtifacts, maxArtifactBytes, type ObjectArtifacts } from "../engine/object-artifacts.ts";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "../esb/dbos.ts";
import { receiptAsset, type ReceiptAsset } from "./assets.ts";

async function withReceipts<T>(use: (db: Client) => Promise<T>) {
  const db = new Client({ ...databaseConnection(databaseUrlFromEnv()), ...databaseLimits() });
  await db.connect();
  try {
    return await use(db);
  } finally { await db.end(); }
}

const assetsSchema = z.array(receiptAsset);
export async function checkpointRunAssets(id: string, load: () => Promise<ReceiptAsset[]>,
  record = recordRunAssets): Promise<ReceiptAsset[] | null> {
  const storage = configuredObjectArtifacts();
  const receipt = await record(id, await load(), storage);
  return storage ? null : receipt;
}

export async function restoreRunAssets(id: string, checkpoint: ReceiptAsset[] | null) {
  if (checkpoint !== null) return checkpoint;
  const assets = await runAssetReceipt(id);
  if (!assets) throw new Error("Run asset receipt is missing.");
  return assets;
}

async function decodeAssets(value: unknown, storage?: ObjectArtifacts) {
  if (value === undefined) return;
  if (Array.isArray(value)) return assetsSchema.parse(value);
  const pointer = artifactPointer.parse(value);
  const bytes = await storage?.getByDigest(pointer.sha256, maxArtifactBytes, pointer);
  if (!bytes) throw new Error("Run asset receipt is missing from configured artifact storage.");
  return assetsSchema.parse(JSON.parse(bytes.toString("utf8")));
}

/** Record Run Assets. */
export async function recordRunAssets(id: string, assets: ReceiptAsset[], storage = configuredObjectArtifacts()) {
  const existing = await runAssetReceipt(id, storage);
  if (existing) return existing;
  const value = storage ? await storage.put(Buffer.from(JSON.stringify(assets))) : assets;
  const stored = await withReceipts(async db => {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["tf4:run-asset-receipts"]);
    if (runtimeDatabaseMigrations()) await db.query(`CREATE TABLE IF NOT EXISTS public.tf4_run_asset_receipts (
      run_id text PRIMARY KEY, assets jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query("INSERT INTO public.tf4_run_asset_receipts (run_id, assets) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING",
      [id, JSON.stringify(value)]);
    const { rows } = await db.query("SELECT assets FROM public.tf4_run_asset_receipts WHERE run_id = $1", [id]);
    await db.query("COMMIT");
    return rows[0]?.assets;
  });
  const result = await decodeAssets(stored, storage);
  if (!result) throw new Error("Run asset receipt was not recorded.");
  return result;
}

/** Run Asset Receipt. */
export async function runAssetReceipt(id: string, storage = configuredObjectArtifacts()) {
  const stored = await withReceipts(async db => {
    const table = await db.query<{ exists: boolean }>("SELECT to_regclass('public.tf4_run_asset_receipts') IS NOT NULL AS exists");
    if (!table.rows[0]?.exists) return;
    const { rows } = await db.query("SELECT assets FROM public.tf4_run_asset_receipts WHERE run_id = $1", [id]);
    return rows[0]?.assets;
  });
  return decodeAssets(stored, storage);
}
