// Implements operator decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { operatorDecisionsSubmission, operatorDecisionsTopic, operatorDecisionsWaiting,
  readOperatorDecisionsReview } from "../engine/operator-decisions.ts";
import { withClient } from "../esb/dbos.ts";
import { lockRunAction } from "./actions.ts";
import { runStatus } from "./artifacts.ts";
import { operatorDecisionGroups } from "./decision-groups.ts";
import { timeline } from "./runtime.ts";
import { stateVersion } from "./summary.ts";

/** Returns operator Decisions Route. */
export async function operatorDecisionsRoute(req: IncomingMessage, repo: string, root: string, id: string, by: string,
  canApprove: boolean, body: (req: IncomingMessage, limit: number) => Promise<unknown>): Promise<[number, unknown]> {
  if (req.method === "GET") {
    const status = await runStatus(root);
    const review = status?.state === operatorDecisionsWaiting && status.decisionRound !== undefined ?
      await readOperatorDecisionsReview(root, status.decisionRound) : undefined;
    if (!review) return [404, { error: "This run is not waiting for operator decisions." }];
    if (!canApprove) return [200, { metrics: review.metrics }];
    const groups = await operatorDecisionGroups(repo, review, await timeline(repo, id), true);
    return [200, { ...review, groups }];
  }
  if (req.method !== "POST") return [405, { error: "Method not allowed." }];
  if (!canApprove) return [403, { error: "Only approvers can submit operator decisions." }];
  const input = operatorDecisionsSubmission.safeParse(await body(req, 6_000_000));
  if (!input.success) return [400, { error: "Invalid operator decisions. Check the required formats and remove duplicates." }];
  const result = await lockRunAction<[number, unknown]>(id, async () => {
    const [workflow, status] = await Promise.all([timeline(repo, id), runStatus(root)]);
    const round = status?.decisionRound;
    if (workflow?.state !== "PENDING" || status?.state !== operatorDecisionsWaiting || round === undefined ||
        input.data.stateVersion !== stateVersion(id, workflow, status))
      return [409, { error: "This review changed. Refresh the run before submitting." }];
    const topic = operatorDecisionsTopic(round);
    await withClient(client => client.send(id, { ...input.data, runId: id, by, round }, topic, `${id}:${topic}`));
    return [202, { accepted: true }];
  });
  return result ?? [409, { error: "Another action is updating this run." }];
}
