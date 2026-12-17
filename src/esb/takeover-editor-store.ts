// Persists the editor lease and terminal Pod receipt against the active takeover.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Client } from "pg";
import { z } from "zod";
import { editorTermination } from "../agents/takeover-editor-proof.ts";
import type { TakeoverRequest } from "../agents/takeover-protocol.ts";
import { auditTakeoverEvent } from "./takeover-request.ts";

export const editorSessionSchema = `CREATE TABLE IF NOT EXISTS public.tf4_workspace_editor (
  run_id text NOT NULL, request_id text NOT NULL, namespace text NOT NULL, session text NOT NULL UNIQUE,
  pod_uid uuid, terminal jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_activity timestamptz NOT NULL DEFAULT clock_timestamp(),
  closing_reason text CHECK (closing_reason IN ('resume', 'idle', 'deadline')),
  PRIMARY KEY (run_id, request_id),
  FOREIGN KEY (run_id, request_id) REFERENCES public.tf4_workspace_recovery (run_id, request_id) ON DELETE CASCADE,
  CHECK (terminal IS NULL OR (pod_uid IS NOT NULL AND closing_reason IS NOT NULL))
)`;

type Transaction = <T>(runId: string, work: (db: Client) => Promise<T>) => Promise<T>;
type Session = { namespace: string; session: string; pod_uid: string | null; capture_sha: string;
  terminal: z.infer<typeof editorTermination> | null; closing_reason: "resume" | "idle" | "deadline" | null;
  expired: null | "idle" | "deadline" };
const idle = "interval '15 minutes'";
const maximum = "interval '1 hour'";
const expired = `CASE WHEN clock_timestamp() >= e.created_at + ${maximum} THEN 'deadline'
  WHEN clock_timestamp() >= e.last_activity + ${idle} THEN 'idle' END`;
const recovery = `FROM public.tf4_workspace_recovery r
  JOIN public.tf4_workspace_fence f ON f.run_id = r.run_id AND f.request_id = r.request_id
  JOIN public.tf4_workspace_takeover_audit a ON a.run_id = r.run_id AND a.request_id = r.request_id`;
const active = `WHERE r.run_id = $1 AND r.request_id = $2 AND a.actor = $3 AND a.action = 'start'
    AND r.capture_sha IS NOT NULL AND r.resume_sha IS NULL`;

export function editorSessionStore(transaction: Transaction, scan: <T>(work: (db: Client) => Promise<T>) => Promise<T>) {
  const params = ({ runId, requestId, actor }: TakeoverRequest) => [runId, requestId, actor];
  async function read(db: Client, request: TakeoverRequest) {
    const { rows: [row] } = await db.query<Session>(`SELECT e.*, r.capture_sha, ${expired} AS expired
      ${recovery} JOIN public.tf4_workspace_editor e ON e.run_id = r.run_id AND e.request_id = r.request_id
      ${active}`, params(request));
    return row;
  }
  return {
    reserve(request: TakeoverRequest, namespace: string, session: string) {
      return transaction(request.runId, async db => {
        await db.query(`INSERT INTO public.tf4_workspace_editor (run_id, request_id, namespace, session)
          SELECT r.run_id, r.request_id, $4, $5 ${recovery} ${active} ON CONFLICT (run_id, request_id) DO NOTHING`,
        [...params(request), namespace, session]);
        return read(db, request);
      });
    },
    inspect: (request: TakeoverRequest) => transaction(request.runId, db => read(db, request)),
    canOpen: (request: TakeoverRequest) => transaction(request.runId, async db => {
      const { rowCount } = await db.query(`SELECT 1 ${recovery} ${active}`, params(request));
      return rowCount === 1;
    }),
    resumeRecorded: (request: TakeoverRequest) => transaction(request.runId, async db => {
      const { rowCount } = await db.query(`SELECT 1 ${recovery}
        WHERE r.run_id = $1 AND r.request_id = $2 AND a.action = 'start' AND a.actor = $3
          AND r.resume_actor = $3 AND r.resume_sha IS NOT NULL`, params(request));
      return rowCount === 1;
    }),
    due: () => scan(async db => {
      const { rows } = await db.query<TakeoverRequest>(`SELECT e.run_id AS "runId", e.request_id AS "requestId", a.actor
        ${recovery} JOIN public.tf4_workspace_editor e ON e.run_id = r.run_id AND e.request_id = r.request_id
        WHERE a.action = 'start' AND r.resume_sha IS NULL AND e.pod_uid IS NOT NULL AND e.terminal IS NULL
          AND (e.closing_reason IS NOT NULL OR (${expired}) IS NOT NULL)
        ORDER BY LEAST(e.created_at + ${maximum}, e.last_activity + ${idle}) LIMIT 100`);
      return rows;
    }),
    bind(request: TakeoverRequest, uid: string) {
      return transaction(request.runId, async db => {
        const row = await read(db, request);
        if (!row || row.closing_reason || row.expired || (row.pod_uid && row.pod_uid !== uid)) return false;
        await db.query("UPDATE public.tf4_workspace_editor SET pod_uid = $3 WHERE run_id = $1 AND request_id = $2",
          [request.runId, request.requestId, uid]);
        await auditTakeoverEvent(db, request.runId, request.requestId, "editor-open", uid);
        return true;
      });
    },
    touch(request: TakeoverRequest) {
      return transaction(request.runId, async db => {
        const row = await read(db, request);
        if (!row?.pod_uid || row.expired || row.closing_reason) return;
        await db.query("UPDATE public.tf4_workspace_editor SET last_activity = clock_timestamp() WHERE run_id = $1 AND request_id = $2",
          [request.runId, request.requestId]);
        return row;
      });
    },
    beginClose(request: TakeoverRequest, reason: "resume" | "expiry") {
      return transaction(request.runId, async db => {
        const row = await read(db, request);
        if (!row?.pod_uid) return;
        const closingReason = row.closing_reason ?? row.expired ?? (reason === "resume" ? "resume" : undefined);
        if (!closingReason) return;
        await db.query("UPDATE public.tf4_workspace_editor SET closing_reason = $3 WHERE run_id = $1 AND request_id = $2",
          [request.runId, request.requestId, closingReason]);
        if (closingReason !== "resume") await auditTakeoverEvent(db, request.runId, request.requestId, "editor-timeout", closingReason);
        return { ...row, closing_reason: closingReason };
      });
    },
    recordStopped(request: TakeoverRequest, input: z.infer<typeof editorTermination>) {
      return transaction(request.runId, async db => {
        const proof = editorTermination.parse(input);
        const row = await read(db, request);
        if (!row?.closing_reason || row.pod_uid !== proof.uid || row.session !== proof.session || row.namespace !== proof.namespace)
          throw new Error("Editor termination does not match the active closing session.");
        await db.query("UPDATE public.tf4_workspace_editor SET terminal = COALESCE(terminal, $3::jsonb) WHERE run_id = $1 AND request_id = $2",
          [request.runId, request.requestId, JSON.stringify(proof)]);
        await auditTakeoverEvent(db, request.runId, request.requestId, "editor-close", proof.uid);
      });
    },
  };
}
