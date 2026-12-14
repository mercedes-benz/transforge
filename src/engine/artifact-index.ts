// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "../esb/dbos.ts";
import type { ArtifactPointer } from "./object-artifacts.ts";

export async function indexRunArtifact(runId: string, name: string, pointer: ArtifactPointer) {
  const db = new Client({ ...databaseConnection(databaseUrlFromEnv()), ...databaseLimits() });
  await db.connect();
  try {
    await db.query("BEGIN");
    if (runtimeDatabaseMigrations()) {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["tf4:artifact-index"]);
      await db.query(`CREATE TABLE IF NOT EXISTS public.tf4_artifact_index (
        run_id text NOT NULL, name text NOT NULL, digest text NOT NULL, pointer jsonb NOT NULL,
        PRIMARY KEY(run_id, name, digest))`);
    }
    await db.query(`INSERT INTO public.tf4_artifact_index (run_id, name, digest, pointer) VALUES ($1, $2, $3, $4)
      ON CONFLICT (run_id, name, digest) DO NOTHING`, [runId, name, pointer.sha256, JSON.stringify(pointer)]);
    await db.query("COMMIT");
  } finally { await db.end(); }
}
