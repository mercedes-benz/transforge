// Checks the live writer inventory and audits each takeover request under the run lock.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Client } from "pg";
import { credentialedTakeoverReason, WorkspaceTakeoverCredentialsDenied } from "../agents/takeover-credentials.ts";
import { pinnedPod, type PinnedPod } from "../agents/takeover-pod.ts";
import type { TakeoverRequest } from "../agents/takeover-protocol.ts";

export const takeoverAuditSchema = `CREATE TABLE IF NOT EXISTS public.tf4_workspace_takeover_audit (
  run_id text NOT NULL, request_id text NOT NULL, actor text NOT NULL,
  action text NOT NULL CHECK (action IN ('start', 'denied')), reason text,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, request_id)
);
CREATE TABLE IF NOT EXISTS public.tf4_workspace_takeover_event (
  run_id text NOT NULL, request_id text NOT NULL, actor text NOT NULL,
  action text NOT NULL,
  evidence text, at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id, request_id, action),
  FOREIGN KEY (run_id, request_id) REFERENCES public.tf4_workspace_takeover_audit (run_id, request_id) ON DELETE CASCADE
);
ALTER TABLE public.tf4_workspace_takeover_event DROP CONSTRAINT IF EXISTS tf4_workspace_takeover_event_action_check;
ALTER TABLE public.tf4_workspace_takeover_event ADD CONSTRAINT tf4_workspace_takeover_event_action_check
  CHECK (action IN ('checkpoint-approved', 'worker-stopped', 'diff', 'resume', 'editor-open', 'editor-close', 'editor-timeout'))`;

export function auditTakeoverEvent(db: Client, runId: string, requestId: string,
  action: "checkpoint-approved" | "worker-stopped" | "diff" | "resume" | "editor-open" | "editor-close" | "editor-timeout",
  evidence: string | null = null) {
  return db.query(`INSERT INTO public.tf4_workspace_takeover_event (run_id, request_id, actor, action, evidence)
    SELECT run_id, request_id, actor, $3, $4 FROM public.tf4_workspace_takeover_audit
    WHERE run_id = $1 AND request_id = $2 AND action = 'start'
    ON CONFLICT (run_id, request_id, action) DO NOTHING`, [runId, requestId, action, evidence]);
}

type Candidate = { writer: string; stage: string; namespace: string | null; name: string | null; uid: string | null };
type VerifyPod = (turn: { namespace: string; name: string; uid: string }) => Promise<PinnedPod>;
const unavailable = "Take over is unavailable: no supported running AgentRun could be verified.";
const supportedStage = /^enterprise:(?:generate:\d+|patch:\d+|wave:\d+:patch:\d+(?::[^:]+)?)$/;

export async function latestTakeoverDenial(db: Client, runId: string) {
  const { rows: [event] } = await db.query<{ reason: string | null }>(`
    SELECT reason FROM public.tf4_workspace_takeover_audit
    WHERE run_id = $1 ORDER BY at DESC, (action = 'start') DESC, request_id DESC LIMIT 1`, [runId]);
  return event?.reason ?? undefined;
}

export async function checkAndFenceWorkspace(db: Client, request: TakeoverRequest, verify: VerifyPod) {
  const { runId, requestId, actor } = request;
  const audit = (action: "start" | "denied", reason?: string) => db.query(`
    INSERT INTO public.tf4_workspace_takeover_audit (run_id, request_id, actor, action, reason)
    VALUES ($1, $2, $3, $4, $5)`, [runId, requestId, actor, action, reason ?? null]);
  const deny = async (reason: string) => {
    await audit("denied", reason);
    return { state: "denied", reason } as const;
  };
  const { rows } = await db.query<Candidate>(`
    SELECT w.id AS writer, w.name AS stage, a.namespace, a.name, a.agentrun_uid AS uid
    FROM public.tf4_workspace_fence f
    JOIN public.tf4_workspace_writer w ON w.run_id = f.run_id
    LEFT JOIN public.tf4_workspace_agentrun a ON a.writer_id = w.id AND a.run_id = w.run_id
    WHERE f.run_id = $1 AND f.request_id IS NULL
    LIMIT 2`, [runId]);
  const candidate = rows[0];
  if (rows.length !== 1 || !candidate?.namespace || !candidate.name || !candidate.uid || !supportedStage.test(candidate.stage))
    return deny(unavailable);
  let pin: PinnedPod;
  try {
    pin = pinnedPod.parse(await verify({ namespace: candidate.namespace, name: candidate.name, uid: candidate.uid }));
  } catch (error) {
    return deny(error instanceof WorkspaceTakeoverCredentialsDenied ? credentialedTakeoverReason : unavailable);
  }
  await db.query("UPDATE public.tf4_workspace_fence SET request_id = $2, writer_ids = $3 WHERE run_id = $1",
    [runId, requestId, [candidate.writer]]);
  await db.query(`INSERT INTO public.tf4_workspace_pod_proof (run_id, request_id, agentrun_uid, pin)
    VALUES ($1, $2, $3, $4::jsonb)`, [runId, requestId, candidate.uid, pin]);
  await audit("start");
  return { state: "quiescing", requestId } as const;
}
