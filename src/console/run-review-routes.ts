// Handles reviews of durable run evidence and operator decisions.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { mutationSubmission } from "../engine/legacy-mutation.ts";
import { nfrSubmission } from "../engine/nfr-contract.ts";
import { nfrRevisionSubmission } from "../engine/nfr-contract-revision.ts";
import { canAct, type Identity } from "./auth.ts";
import { mutationApprovalView, submitMutationApproval } from "./mutation-approval.ts";
import { type localNfrDelegation, nfrContractView, submitNfrContract, submitNfrRevision } from "./nfr-contract.ts";
import { operatorDecisionsRoute } from "./operator-decisions.ts";
import { replayReviewRoute } from "./replay-review.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";
import { twinContractReview } from "./twin-contract-review.ts";

type RunReview = {
  repo: string;
  root: string;
  id: string;
  delegation: ReturnType<typeof localNfrDelegation>;
};

/** Matches review routes for an authenticated request with a resolved run directory. */
export async function runReviewRoutes(req: IncomingMessage, action: string | undefined, user: Identity,
  { repo, root, id, delegation }: RunReview): Promise<JsonRouteResponse | undefined> {
  const canApprove = canAct(user, "approve");
  switch (action) {
    case "twin-contract":
      return twinContractReview(req, root, id, user.subject, canApprove);
    case "operator-decisions":
      return operatorDecisionsRoute(req, repo, root, id, user.subject, canApprove, body);
    case "replay-manifest":
      return replayReviewRoute(req, repo, root, id, user.subject, canApprove, body);
    case "mutation-approval": {
      if (req.method === "GET") {
        const view = await mutationApprovalView(repo, root, id);
        return view ? [200, view] : [404, { error: "Mutation review not found." }];
      }
      if (req.method !== "POST") return;
      if (!canApprove) return [403, { error: "Only approvers can approve mutations." }];
      const input = mutationSubmission.safeParse(await body(req));
      if (!input.success) return [400, { error: "Invalid mutation approval." }];
      return await submitMutationApproval(repo, root, id, user.subject, input.data)
        ? [202, { approved: true }] : [409, { error: "The run changed or the action is not eligible." }];
    }
    case "nfr-contract-revision": {
      if (req.method !== "POST") return;
      if (!canApprove || !delegation || delegation.runId !== id)
        return [403, { error: "An approver and a run-scoped delegation are required." }];
      const input = nfrRevisionSubmission.safeParse(await body(req));
      if (!input.success) return [400, { error: "Invalid NFR revision." }];
      const result = await submitNfrRevision(repo, root, id, user.subject, input.data, delegation);
      return result ? [result.status, result.body] :
        [409, { error: "The run changed or this NFR revision is not eligible." }];
    }
    case "nfr-contract": {
      if (req.method === "GET") {
        const view = await nfrContractView(repo, root, id, canApprove);
        return view ? [200, view] : [404, { error: "NFR contract not found." }];
      }
      if (req.method !== "POST") return;
      if (!canApprove) return [403, { error: "Only approvers can lock NFR contracts." }];
      const input = nfrSubmission.safeParse(await body(req, 6_000_000));
      if (!input.success) return [400, { error: "Invalid NFR contract." }];
      const result = await submitNfrContract(repo, root, id, user.subject, input.data, delegation?.runId === id ? delegation : undefined);
      return result ? [result.status, result.body] :
        [409, { error: "The run changed or this contract is already locked." }];
    }
  }
}
