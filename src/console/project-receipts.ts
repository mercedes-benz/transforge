// Implements project receipts.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import type { Project } from "../project/schema.ts";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "../esb/dbos.ts";

/** Record Project Launch. */
export async function recordProjectLaunch(project: Project) {
  const db = new Client({ ...databaseConnection(databaseUrlFromEnv()), ...databaseLimits() });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["tf4:project-launch"]);
    if (runtimeDatabaseMigrations()) await db.query(`CREATE TABLE IF NOT EXISTS public.tf4_project_launch (
      project_id text PRIMARY KEY, definition jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query(`INSERT INTO public.tf4_project_launch (project_id, definition) VALUES ($1, $2::jsonb)
      ON CONFLICT (project_id) DO UPDATE SET definition = EXCLUDED.definition, recorded_at = now()`,
      [project.name, JSON.stringify(project)]);
    await db.query("COMMIT");
  } finally { await db.end(); }
}
