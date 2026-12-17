// Binds an already verified candidate to a failed takeover capture.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Client } from "pg";
import { z } from "zod";
import type { TakeoverRequest } from "../agents/takeover-protocol.ts";
import { auditTakeoverEvent } from "./takeover-request.ts";

export const checkpointUnavailable = "No verified checkpoint is available for this takeover.";
export const verifiedCheckpoint = z.strictObject({
  candidate: z.string().regex(/^[a-f0-9]{40}$/),
  archive: z.string().regex(/^[a-f0-9]{64}$/),
  ledger: z.string().regex(/^[a-f0-9]{64}$/),
  gate: z.string().regex(/^enterprise:(?:wave:[1-9][0-9]*:)?verify:[0-9]+$/),
});
export type VerifiedCheckpoint = z.infer<typeof verifiedCheckpoint>;
export const takeoverCheckpointSchema = `
CREATE TABLE IF NOT EXISTS public.tf4_workspace_verified_checkpoint (
  run_id text PRIMARY KEY REFERENCES public.tf4_workspace_fence (run_id) ON DELETE CASCADE,
  candidate_sha text NOT NULL, archive_sha text NOT NULL
);
ALTER TABLE public.tf4_workspace_verified_checkpoint ADD COLUMN IF NOT EXISTS continuation jsonb;
CREATE TABLE IF NOT EXISTS public.tf4_workspace_checkpoint_selection (
  run_id text NOT NULL, request_id text NOT NULL,
  candidate_sha text, archive_sha text, reason text, at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, request_id),
  FOREIGN KEY (run_id, request_id) REFERENCES public.tf4_workspace_recovery (run_id, request_id) ON DELETE CASCADE,
  CHECK ((candidate_sha IS NOT NULL AND archive_sha IS NOT NULL AND reason IS NULL)
    OR (candidate_sha IS NULL AND archive_sha IS NULL AND reason IS NOT NULL))
);
ALTER TABLE public.tf4_workspace_checkpoint_selection ADD COLUMN IF NOT EXISTS continuation jsonb;
CREATE TABLE IF NOT EXISTS public.tf4_workspace_checkpoint_replay (
  run_id text NOT NULL, request_id text NOT NULL, actor text NOT NULL, gate text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(), stopped_at timestamptz, restored_at timestamptz,
  PRIMARY KEY (run_id, request_id),
  FOREIGN KEY (run_id, request_id) REFERENCES public.tf4_workspace_checkpoint_selection (run_id, request_id) ON DELETE CASCADE,
  CHECK (restored_at IS NULL OR stopped_at IS NOT NULL)
)`;

export function saveVerifiedCheckpoint(db: Client, runId: string, input: VerifiedCheckpoint) {
  const checkpoint = verifiedCheckpoint.parse(input);
  return db.query(`INSERT INTO public.tf4_workspace_verified_checkpoint (run_id, candidate_sha, archive_sha, continuation)
    SELECT run_id, $2, $3, $4::jsonb FROM public.tf4_workspace_fence WHERE run_id = $1 AND request_id IS NULL
    ON CONFLICT (run_id) DO UPDATE SET candidate_sha = EXCLUDED.candidate_sha, archive_sha = EXCLUDED.archive_sha,
      continuation = EXCLUDED.continuation`, [runId, checkpoint.candidate, checkpoint.archive, checkpoint]);
}

export async function selectTakeoverCheckpoint(db: Client, runId: string, requestId: string) {
  await db.query(`INSERT INTO public.tf4_workspace_checkpoint_selection (run_id, request_id, candidate_sha, archive_sha, reason, continuation)
    SELECT r.run_id, r.request_id, c.candidate_sha, c.archive_sha, CASE WHEN c.archive_sha IS NULL THEN $3 END, c.continuation
    FROM public.tf4_workspace_recovery r LEFT JOIN public.tf4_workspace_verified_checkpoint c
      ON c.run_id = r.run_id AND c.continuation IS NOT NULL
    WHERE r.run_id = $1 AND r.request_id = $2 AND r.capture_sha IS NULL
    ON CONFLICT (run_id, request_id) DO NOTHING`, [runId, requestId, checkpointUnavailable]);
  const { rows: [selection] } = await db.query<{ reason: string | null; continuation: unknown }>(
    "SELECT continuation, reason FROM public.tf4_workspace_checkpoint_selection WHERE run_id = $1 AND request_id = $2", [runId, requestId]);
  if (!selection) return;
  const parsed = verifiedCheckpoint.safeParse(selection.continuation);
  return parsed.success ? { checkpoint: parsed.data, reason: null } : { checkpoint: null, reason: checkpointUnavailable };
}

type RunTransaction = <T>(runId: string, work: (db: Client) => Promise<T>) => Promise<T>;
export function checkpointReplay(transaction: RunTransaction) {
  async function authority(db: Client, runId: string, requestId: string) {
    const { rows: [row] } = await db.query<{ continuation: unknown; stopped_at: Date | null; restored_at: Date | null }>(`
      SELECT s.continuation, p.stopped_at, p.restored_at
      FROM public.tf4_workspace_checkpoint_replay p
      JOIN public.tf4_workspace_checkpoint_selection s USING (run_id, request_id)
      JOIN public.tf4_workspace_fence f USING (run_id)
      WHERE p.run_id = $1 AND p.request_id = $2 AND (f.request_id = p.request_id OR p.restored_at IS NOT NULL)`,
    [runId, requestId]);
    if (row) return { ...row, checkpoint: verifiedCheckpoint.parse(row.continuation) };
  }
  return {
    approve({ runId, requestId, actor }: TakeoverRequest) {
      return transaction(runId, async db => {
        const { rowCount } = await db.query(`
          INSERT INTO public.tf4_workspace_checkpoint_replay (run_id, request_id, actor, gate)
          SELECT s.run_id, s.request_id, a.actor, s.continuation->>'gate'
          FROM public.tf4_workspace_checkpoint_selection s
          JOIN public.tf4_workspace_fence f USING (run_id)
          JOIN public.tf4_workspace_takeover_audit a ON a.run_id = s.run_id AND a.request_id = s.request_id
          WHERE s.run_id = $1 AND s.request_id = $2 AND f.request_id = s.request_id
            AND a.action = 'start' AND a.actor = $3 AND s.continuation->>'gate' LIKE 'enterprise:wave:%'
          ON CONFLICT (run_id, request_id) DO UPDATE SET actor = EXCLUDED.actor
          WHERE tf4_workspace_checkpoint_replay.actor = EXCLUDED.actor`, [runId, requestId, actor]);
        if (rowCount === 1) await auditTakeoverEvent(db, runId, requestId, "checkpoint-approved");
        return rowCount === 1;
      });
    },
    async approved(runId: string, requestId: string) {
      return transaction(runId, async db => Boolean(await authority(db, runId, requestId)));
    },
    acknowledgeStopped(runId: string, requestId: string) {
      return transaction(runId, async db => {
        const { rowCount } = await db.query(`
          UPDATE public.tf4_workspace_checkpoint_replay p SET stopped_at = COALESCE(p.stopped_at, clock_timestamp())
          FROM public.tf4_workspace_fence f
          WHERE p.run_id = $1 AND p.request_id = $2 AND f.run_id = p.run_id
            AND (p.restored_at IS NOT NULL OR (f.request_id = p.request_id AND NOT EXISTS
              (SELECT 1 FROM public.tf4_workspace_writer w WHERE w.run_id = p.run_id)))`, [runId, requestId]);
        if (rowCount === 1) await auditTakeoverEvent(db, runId, requestId, "worker-stopped");
        return rowCount === 1;
      });
    },
    restore(runId: string, requestId: string, restore: (checkpoint: VerifiedCheckpoint) => Promise<void>) {
      return transaction(runId, async db => {
        const record = await authority(db, runId, requestId);
        if (!record?.stopped_at) return;
        if (!record.restored_at) {
          await restore(record.checkpoint);
          await db.query(`UPDATE public.tf4_workspace_checkpoint_replay SET restored_at = clock_timestamp()
            WHERE run_id = $1 AND request_id = $2`, [runId, requestId]);
          await db.query(`UPDATE public.tf4_workspace_fence SET request_id = NULL, writer_ids = NULL
            WHERE run_id = $1 AND request_id = $2`, [runId, requestId]);
          await auditTakeoverEvent(db, runId, requestId, "resume", record.checkpoint.archive);
        }
        return record.checkpoint;
      });
    },
  };
}
