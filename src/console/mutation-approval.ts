// Implements mutation approval.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import { approvedMutations, mutationPermission, mutationReview, mutationTopic, mutationWaiting, recordMutationApproval,
  type mutationSubmission } from "../engine/legacy-mutation.ts";
import { mutationDefinitionSha } from "../engine/legacy-mutation-definition.ts";
import { withClient } from "../esb/dbos.ts";
import { lockRunAction } from "./actions.ts";
import { containedFile, runStatus } from "./artifacts.ts";
import { timeline } from "./runtime.ts";
import { stateVersion } from "./summary.ts";

async function view(repo: string, root: string, runId: string) {
  const [workflow, status, file] = await Promise.all([timeline(repo, runId), runStatus(root), containedFile(root, "inventory/mutation-review.json")]);
  if (workflow?.state !== "PENDING" || status?.state !== mutationWaiting || !file) return;
  const review = mutationReview.parse(JSON.parse(await readFile(file, "utf8")));
  const version = stateVersion(runId, workflow, status);
  const allowed = mutationPermission(review, await approvedMutations(runId, version, review.candidateSha));
  return { ...review, stateVersion: version,
    actions: review.actions.map(action => ({ ...action, definitionSha256: mutationDefinitionSha(action) })),
    approved: review.actions.map(action => action.actionId).filter(allowed) };
}

/** Defines mutation Approval View. */
export const mutationApprovalView = view;

/** Returns submit Mutation Approval. */
export async function submitMutationApproval(repo: string, root: string, runId: string, by: string, input: z.infer<typeof mutationSubmission>) {
  return lockRunAction(runId, async () => {
    const review = await view(repo, root, runId);
    if (!review || review.stateVersion !== input.stateVersion ||
        !review.actions.some(action => action.actionId === input.actionId && action.definitionSha256 === input.definitionSha256)) return false;
    await recordMutationApproval({ ...input, runId, candidateSha: review.candidateSha, by, at: new Date().toISOString() });
    const approved = new Map((await approvedMutations(runId, review.stateVersion, review.candidateSha))
      .map(row => [row.action_id, row.definition_sha256]));
    if (approved.get(input.actionId) !== input.definitionSha256) return false;
    if (review.actions.every(action => approved.get(action.actionId) === action.definitionSha256)) {
      await withClient(client => client.send(runId, { candidateSha: review.candidateSha, stateVersion: review.stateVersion },
        `${mutationTopic}:${review.candidateSha}`, review.stateVersion));
    }
    return true;
  });
}
