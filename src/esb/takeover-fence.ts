// Serializes run writer admission and takeover requests in the DBOS database.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import type { TakeoverRequest, WriterFence } from "../agents/takeover-protocol.ts";
import { pinnedPod, terminatedPod, type PinnedPod, type ProofStore, type TerminatedPod } from "../agents/takeover-pod.ts";
import { checkpointReplay, saveVerifiedCheckpoint, selectTakeoverCheckpoint, takeoverCheckpointSchema, type VerifiedCheckpoint } from "./takeover-checkpoint.ts";
import { auditTakeoverEvent, checkAndFenceWorkspace, latestTakeoverDenial, takeoverAuditSchema } from "./takeover-request.ts";
import { editorSessionSchema, editorSessionStore } from "./takeover-editor-store.ts";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "./dbos.ts";
export type WriterAdmission = <T>(runId: string, name: string, work: () => Promise<T>) => Promise<T>;
export const unfencedWriter: WriterAdmission = (_runId, _name, work) => work();
type AgentRunName = { namespace: string; name: string };
type RegisteredTurn = AgentRunName & { uid: string };
const admission = new AsyncLocalStorage<{ fence: DbosWorkspaceFence; runId: string; writerId: string }>();

export function admitStandaloneAgentRun<T>(runId: string, work: () => Promise<T>): Promise<T> {
  if (admission.getStore() || process.env.TF4_WORKSPACE_TAKEOVER_FENCE !== "1") return work();
  return new DbosWorkspaceFence().withWriter(runId, "standalone:agentrun", work);
}

export function registerAgentRun(turn: AgentRunName, apply: (registered: boolean) => Promise<string>) {
  const writer = admission.getStore();
  return writer ? writer.fence.applyAgentRun(writer.runId, writer.writerId, turn, () => apply(true)) : apply(false);
}

export function currentAgentRunFence(turn: RegisteredTurn) {
  const writer = admission.getStore();
  if (writer) return writer.fence.agentRunFence(writer.runId, writer.writerId, turn);
}

export function whileAgentRunUnfenced<T>(work: () => Promise<T>): Promise<{ result: T } | undefined> {
  const writer = admission.getStore();
  return writer ? writer.fence.whileUnfenced(writer.runId, work) : work().then(result => ({ result }));
}
export function configuredWriterAdmission(env = process.env) {
  return env.TF4_WORKSPACE_TAKEOVER_FENCE === "1" ? new DbosWorkspaceFence() :
    { withWriter: unfencedWriter, withDispatch: unfencedWriter };
}

const schema = `CREATE TABLE IF NOT EXISTS public.tf4_workspace_fence (
  run_id text PRIMARY KEY, request_id text, writer_ids text[],
  CHECK ((request_id IS NULL) = (writer_ids IS NULL))
);
CREATE TABLE IF NOT EXISTS public.tf4_workspace_writer (
  id text PRIMARY KEY, run_id text NOT NULL REFERENCES public.tf4_workspace_fence (run_id), name text NOT NULL
);
CREATE TABLE IF NOT EXISTS public.tf4_workspace_agentrun (
  namespace text NOT NULL, name text NOT NULL, writer_id text NOT NULL,
  run_id text NOT NULL REFERENCES public.tf4_workspace_fence (run_id), agentrun_uid uuid,
  PRIMARY KEY (namespace, name)
);
CREATE TABLE IF NOT EXISTS public.tf4_workspace_pod_proof (
  run_id text NOT NULL REFERENCES public.tf4_workspace_fence (run_id), request_id text NOT NULL, agentrun_uid uuid NOT NULL,
  pin jsonb NOT NULL, terminal jsonb, PRIMARY KEY (run_id, request_id, agentrun_uid)
);
CREATE TABLE IF NOT EXISTS public.tf4_workspace_recovery (
  run_id text NOT NULL REFERENCES public.tf4_workspace_fence (run_id) ON DELETE CASCADE, request_id text NOT NULL,
  capture_sha text, resume_sha text, resume_actor text, diff_sha text, rehydrated boolean NOT NULL DEFAULT false,
  PRIMARY KEY (run_id, request_id)
);
${takeoverAuditSchema};
${takeoverCheckpointSchema}; ${editorSessionSchema}`;
/** A registered operation can outlive its DB connection; do not auto-expire its writer record. */
export class DbosWorkspaceFence {
  private initialization?: Promise<void>;
  constructor(private readonly databaseUrl = databaseUrlFromEnv()) {}
  private async transaction<T>(key: string, work: (db: Client) => Promise<T>) {
    const db = new Client({ ...databaseConnection(this.databaseUrl), ...databaseLimits() });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } finally {
      await db.end();
    }
  }

  private async forRun<T>(id: string, work: (db: Client) => Promise<T>) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(id)) throw new Error("Invalid takeover run identity.");
    if (runtimeDatabaseMigrations()) {
      this.initialization ??= this.transaction("tf4:workspace-fence-schema", async db => { await db.query(schema); })
        .catch(error => { this.initialization = undefined; throw error; });
      await this.initialization;
    }
    return this.transaction(`tf4:workspace-fence:${id}`, work);
  }

  readonly withWriter: WriterAdmission = async (runId, name, work) => {
    const writer = randomUUID();
    for (;;) {
      const admitted = await this.forRun(runId, async db => {
        await db.query("INSERT INTO public.tf4_workspace_fence (run_id) VALUES ($1) ON CONFLICT DO NOTHING", [runId]);
        const { rows } = await db.query<{ request_id: string | null }>(
          "SELECT request_id FROM public.tf4_workspace_fence WHERE run_id = $1", [runId]);
        if (!rows.length || rows[0]!.request_id !== null) return false;
        await db.query("INSERT INTO public.tf4_workspace_writer (id, run_id, name) VALUES ($1, $2, $3)", [writer, runId, name]);
        return true;
      });
      if (admitted) break;
      await setTimeout(1000);
    }
    let completed = false;
    try {
      const result = await admission.run({ fence: this, runId, writerId: writer }, work);
      completed = true;
      return result;
    } finally {
      await this.forRun(runId, async db => { await db.query(
        `DELETE FROM public.tf4_workspace_writer WHERE id = $1 AND run_id = $2
         AND NOT EXISTS (SELECT 1 FROM public.tf4_workspace_agentrun
           WHERE writer_id = $1 AND (agentrun_uid IS NULL OR NOT $3))`,
        [writer, runId, completed]); });
    }
  };

  async applyAgentRun(runId: string, writerId: string, turn: AgentRunName, apply: () => Promise<string>) {
    const { namespace, name } = turn;
    const assertAdmission = async (db: Client) => {
      const { rowCount } = await db.query(
        `SELECT 1 FROM public.tf4_workspace_fence f JOIN public.tf4_workspace_writer w ON f.run_id = w.run_id
         WHERE f.run_id = $1 AND w.id = $2 AND f.request_id IS NULL`, [runId, writerId]);
      if (rowCount !== 1) throw new Error("AgentRun dispatch blocked by the workspace fence.");
    };
    await this.forRun(runId, async db => {
      await assertAdmission(db);
      await db.query(`INSERT INTO public.tf4_workspace_agentrun (namespace, name, writer_id, run_id)
        VALUES ($1, $2, $3, $4)`, [namespace, name, writerId, runId]);
    });
    return this.forRun(runId, async db => {
      await assertAdmission(db);
      const uid = await apply();
      await db.query(`UPDATE public.tf4_workspace_agentrun SET agentrun_uid = $3
        WHERE namespace = $1 AND name = $2`, [namespace, name, uid]);
      return uid;
    });
  }

  agentRunFence(runId: string, writerId: string, turn: RegisteredTurn) {
    return this.forRun(runId, async db => {
      const { rows: [record] } = await db.query<{ request_id: string }>(
        `SELECT f.request_id FROM public.tf4_workspace_fence f JOIN public.tf4_workspace_agentrun a ON f.run_id = a.run_id
         WHERE a.namespace = $2 AND a.name = $3 AND a.agentrun_uid = $4 AND a.writer_id = $5
           AND f.run_id = $1 AND a.writer_id = ANY(f.writer_ids)`,
        [runId, turn.namespace, turn.name, turn.uid, writerId]);
      if (record) return { requestId: record.request_id, store: this.podProofStore(runId, record.request_id, turn) };
    });
  }

  podProofStore(runId: string, requestId: string, turn: RegisteredTurn): ProofStore {
    const forRequest = <T>(work: (db: Client) => Promise<T>) => this.forRun(runId, async db => {
      const { rowCount } = await db.query(
        `SELECT 1 FROM public.tf4_workspace_fence f JOIN public.tf4_workspace_agentrun a ON f.run_id = a.run_id
         WHERE f.run_id = $1 AND f.request_id = $2 AND a.agentrun_uid = $3 AND a.namespace = $4 AND a.name = $5
           AND a.writer_id = ANY(f.writer_ids)`, [runId, requestId, turn.uid, turn.namespace, turn.name]);
      if (rowCount !== 1) throw new Error("The AgentRun is not registered to this takeover request.");
      return work(db);
    });
    const keys = [runId, requestId, turn.uid];
    return {
      read: () => forRequest(async db => {
        const { rows: [row] } = await db.query(
          `SELECT pin, terminal FROM public.tf4_workspace_pod_proof
           WHERE run_id = $1 AND request_id = $2 AND agentrun_uid = $3`, keys);
        if (row) return { pin: pinnedPod.parse(row.pin), terminal: terminatedPod.nullable().parse(row.terminal) };
      }),
      pin: (pin: PinnedPod) => forRequest(async db => {
        const { rowCount } = await db.query(
          `INSERT INTO public.tf4_workspace_pod_proof (run_id, request_id, agentrun_uid, pin)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (run_id, request_id, agentrun_uid) DO UPDATE SET pin = EXCLUDED.pin
           WHERE tf4_workspace_pod_proof.pin = EXCLUDED.pin`, [...keys, pinnedPod.parse(pin)]);
        if (rowCount !== 1) throw new Error("The retained Pod identity changed.");
      }),
      record: (proof: TerminatedPod) => forRequest(async db => {
        const { rowCount } = await db.query(
          `UPDATE public.tf4_workspace_pod_proof SET terminal = COALESCE(terminal, $4::jsonb)
           WHERE run_id = $1 AND request_id = $2 AND agentrun_uid = $3 AND $4::jsonb @> pin`,
          [...keys, terminatedPod.parse(proof)]);
        if (rowCount !== 1) throw new Error("The terminal observation does not match the retained Pod.");
      }),
    };
  }

  whileUnfenced<T>(runId: string, work: () => Promise<T>) {
    return this.forRun(runId, async db => {
      const { rows: [row] } = await db.query<{ request_id: string | null }>(
        "SELECT request_id FROM public.tf4_workspace_fence WHERE run_id = $1", [runId]);
      if (row?.request_id == null) return { result: await work() };
    });
  }

  recordWorkspaceCapture(runId: string, requestId: string, podUid: string, capture: () => Promise<string | null>) {
    return this.forRun(runId, async db => {
      const { rowCount } = await db.query(`
        SELECT 1 FROM public.tf4_workspace_fence f
        JOIN public.tf4_workspace_agentrun a ON a.run_id = f.run_id AND a.writer_id = f.writer_ids[1]
        JOIN public.tf4_workspace_pod_proof p ON p.run_id = f.run_id AND p.request_id = f.request_id
          AND p.agentrun_uid = a.agentrun_uid
        WHERE f.run_id = $1 AND f.request_id = $2 AND cardinality(f.writer_ids) = 1 AND p.terminal->>'podUid' = $3
          AND p.terminal @> '{"credentialFree": true}'::jsonb
          AND NOT EXISTS (SELECT 1 FROM public.tf4_workspace_writer w WHERE w.run_id = f.run_id)`, [runId, requestId, podUid]);
      if (rowCount !== 1) throw new Error("The registered writer inventory does not prove a single stopped workspace.");
      const { rows: [existing] } = await db.query<{ capture_sha: string | null }>(
        "SELECT capture_sha FROM public.tf4_workspace_recovery WHERE run_id = $1 AND request_id = $2", [runId, requestId]);
      if (existing) return existing.capture_sha;
      const sha = await capture();
      await db.query("INSERT INTO public.tf4_workspace_recovery (run_id, request_id, capture_sha) VALUES ($1, $2, $3)",
        [runId, requestId, sha]);
      if (!sha) await selectTakeoverCheckpoint(db, runId, requestId);
      return sha;
    });
  }

  recordVerifiedCheckpoint(runId: string, checkpoint: VerifiedCheckpoint) {
    return this.forRun(runId, db => saveVerifiedCheckpoint(db, runId, checkpoint));
  }

  checkpointSelection(runId: string, requestId: string) {
    return this.forRun(runId, db => selectTakeoverCheckpoint(db, runId, requestId));
  }
  takeoverDenial(runId: string) { return this.forRun(runId, db => latestTakeoverDenial(db, runId)); }
  readonly checkpointReplay = checkpointReplay((id, work) => this.forRun(id, work));
  readonly editorSessions = editorSessionStore((id, work) => this.forRun(id, work), work => this.forRun("editor-expiry-scan", work));
  applyWorkspaceResume(runId: string, requestId: string, restore: (sha: string) => Promise<void>) {
    return this.forRun(runId, async db => {
      const { rows: [record] } = await db.query<{ resume_sha: string | null; rehydrated: boolean }>(`
        SELECT r.resume_sha, r.rehydrated FROM public.tf4_workspace_recovery r
        JOIN public.tf4_workspace_fence f USING (run_id)
        WHERE r.run_id = $1 AND r.request_id = $2 AND
          (r.rehydrated OR (f.request_id = $2 AND r.resume_actor IS NOT NULL AND r.diff_sha IS NOT NULL))`, [runId, requestId]);
      if (!record?.resume_sha) return;
      if (!record.rehydrated) {
        await restore(record.resume_sha);
        await db.query("UPDATE public.tf4_workspace_recovery SET rehydrated = true WHERE run_id = $1 AND request_id = $2", [runId, requestId]);
        await db.query("UPDATE public.tf4_workspace_fence SET request_id = NULL, writer_ids = NULL WHERE run_id = $1", [runId]);
        await auditTakeoverEvent(db, runId, requestId, "resume", record.resume_sha);
      }
      return record.resume_sha;
    });
  }
  recordWorkspaceResume(request: TakeoverRequest, captureSha: string, resumeSha: string, diffSha: string) {
    if (!request.actor.trim() || request.actor.length > 256 ||
        [captureSha, resumeSha, diffSha].some(value => !/^[a-f0-9]{64}$/.test(value)))
      throw new Error("Invalid workspace resume evidence.");
    return this.forRun(request.runId, async db => {
      const { rowCount } = await db.query(`
        UPDATE public.tf4_workspace_recovery r SET resume_sha = $4, resume_actor = $5, diff_sha = $6
        FROM public.tf4_workspace_fence f, public.tf4_workspace_takeover_audit a
        WHERE r.run_id = $1 AND r.request_id = $2 AND r.capture_sha = $3 AND f.run_id = r.run_id
          AND a.run_id = r.run_id AND a.request_id = r.request_id AND a.action = 'start' AND a.actor = $5
          AND EXISTS (SELECT 1 FROM public.tf4_workspace_editor e WHERE e.run_id = r.run_id AND e.request_id = r.request_id AND e.terminal IS NOT NULL)
          AND ((f.request_id = r.request_id AND r.resume_sha IS NULL) OR
            (r.resume_sha = $4 AND r.resume_actor = $5 AND r.diff_sha = $6))`,
      [request.runId, request.requestId, captureSha, resumeSha, request.actor, diffSha]);
      if (rowCount !== 1) throw new Error("Resume evidence does not match the active takeover.");
      await auditTakeoverEvent(db, request.runId, request.requestId, "diff", diffSha);
    });
  }

  /** Do not race a child enqueue against acquisition of its parent's fence. */
  readonly withDispatch: WriterAdmission = async (runId, _name, work) => {
    for (;;) {
      const issued = await this.whileUnfenced(runId, work);
      if (issued) return issued.result;
      await setTimeout(1000);
    }
  };
  /** Pin a verified eligible writer and audit the result in the fence transaction. */
  requestTakeover(request: TakeoverRequest, verify: Parameters<typeof checkAndFenceWorkspace>[2]) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(request.requestId) || !request.actor.trim() || request.actor.length > 256)
      throw new Error("Invalid takeover request or actor identity.");
    return this.forRun(request.runId, db => checkAndFenceWorkspace(db, request, verify));
  }
  /** Inventory admissions made before the fence. This is not a Kubernetes process inventory. */
  fenceWriters({ runId, requestId }: TakeoverRequest): Promise<WriterFence> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(requestId)) throw new Error("Invalid takeover request identity.");
    return this.forRun(runId, async db => {
      const { rows: [row] } = await db.query<{ request_id: string | null; writer_ids: string[] | null }>(
        "SELECT request_id, writer_ids FROM public.tf4_workspace_fence WHERE run_id = $1", [runId]);
      if (!row || (row.request_id !== null && row.request_id !== requestId)) throw new Error("Run cannot be fenced for this request.");
      if (row.writer_ids !== null) return { id: requestId, writerIds: row.writer_ids };
      const { rows } = await db.query<{ id: string }>(
        "SELECT id FROM public.tf4_workspace_writer WHERE run_id = $1 ORDER BY id", [runId]);
      const writerIds = rows.map(writer => writer.id);
      if (!writerIds.length) throw new Error("No in-flight writer for takeover.");
      await db.query("UPDATE public.tf4_workspace_fence SET request_id = $2, writer_ids = $3 WHERE run_id = $1",
        [runId, requestId, writerIds]);
      return { id: requestId, writerIds };
    });
  }
}
