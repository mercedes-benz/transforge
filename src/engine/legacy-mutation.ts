// Implements legacy mutation.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Client } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { z } from "zod";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "../esb/dbos.ts";
import { mutationDefinition, mutationDefinitionSha } from "./legacy-mutation-definition.ts";

/** Defines mutation Waiting. */
export const mutationWaiting = "waiting_mutation_approval";
/** Defines mutation Topic. */
export const mutationTopic = "mutation_approval";
const sha = z.string().regex(/^[a-f0-9]{64}$/);
/** Defines mutation Review. */
export const mutationReview = z.strictObject({ candidateSha: z.string().regex(/^[a-f0-9]{40}$/),
  actions: z.array(mutationDefinition).min(1).max(2000) })
  .refine(review => new Set(review.actions.map(action => action.actionId)).size === review.actions.length);
/** Defines mutation Submission. */
export const mutationSubmission = z.strictObject({ stateVersion: sha, actionId: mutationDefinition.shape.actionId, definitionSha256: sha });
type Approval = z.infer<typeof mutationSubmission> & { runId: string; candidateSha: string; by: string; at: string };

async function withApprovals<T>(fn: (db: Client) => Promise<T>) {
  const db = new Client({ ...databaseConnection(databaseUrlFromEnv()), ...databaseLimits() });
  await db.connect();
  try {
    if (runtimeDatabaseMigrations()) await db.query(`CREATE TABLE IF NOT EXISTS public.tf4_reviewed_mutation_approval (
      run_id text NOT NULL, action_id text NOT NULL, state_version text NOT NULL,
      candidate_sha text NOT NULL, definition_sha256 text NOT NULL, approver text NOT NULL, approved_at timestamptz NOT NULL,
      PRIMARY KEY (run_id, action_id, state_version)
    )`);
    return await fn(db);
  } finally { await db.end(); }
}

/** Record Mutation Approval. */
export const recordMutationApproval = (approval: Approval) => withApprovals(async db => {
  await db.query(`INSERT INTO public.tf4_reviewed_mutation_approval
    (run_id, action_id, state_version, candidate_sha, definition_sha256, approver, approved_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
  [approval.runId, approval.actionId, approval.stateVersion, approval.candidateSha, approval.definitionSha256, approval.by, approval.at]);
});

type ApprovedDefinition = { action_id: string; definition_sha256: string };
/** Defines approved Mutations. */
export const approvedMutations = (runId: string, version: string, candidateSha: string) => withApprovals(async db => {
  const { rows } = await db.query<ApprovedDefinition>(
    `SELECT action_id, definition_sha256 FROM public.tf4_reviewed_mutation_approval
    WHERE run_id = $1 AND state_version = $2 AND candidate_sha = $3 ORDER BY action_id`,
    [runId, version, candidateSha]);
  return rows;
});

/** Returns mutation Permission. */
export function mutationPermission(review: z.infer<typeof mutationReview>, approved: readonly ApprovedDefinition[]) {
  const allowed = new Map(approved.map(row => [row.action_id, row.definition_sha256]));
  const actions = new Map(review.actions.map(action => [action.actionId, mutationDefinitionSha(action)]));
  return (action: string) => actions.has(action) && allowed.get(action) === actions.get(action);
}

/** Defines mutation Signal. */
export const mutationSignal = z.strictObject({
  candidateSha: z.string().regex(/^[a-f0-9]{40}$/),
  stateVersion: sha,
});
