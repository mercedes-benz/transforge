// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { runWorkflowName } from "../engine/run.ts";
import { draftFile, legacyContractWaiting, readTwinContract, twinContractGate, twinContractSubmission, twinContractWaiting } from "../engine/twin-contract-freeze.ts";
import { twinGenerationWorkflowName } from "../engine/twin-generation.ts";
import { approvalTopic } from "../esb/index.ts";
import { withClient } from "../esb/dbos.ts";
import { containedFile, runStatus } from "./artifacts.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";

export async function twinContractReview(req: IncomingMessage, root: string, id: string, by: string,
  canApprove: boolean): Promise<JsonRouteResponse> {
  if (req.method !== "GET" && req.method !== "POST") return [405, { error: "Unsupported method." }];
  if (req.method === "POST" && !canApprove) return [403, { error: "Only approvers can freeze a twin contract." }];
  const file = await containedFile(root, draftFile);
  if (!file) return [404, { error: "Twin contract draft not found." }];
  const draft = await readTwinContract(file);
  if (req.method === "GET") return [200, draft];
  const input = twinContractSubmission.safeParse(await body(req));
  if (!input.success) return [400, { error: "Invalid twin contract approval." }];
  const legacy = "kind" in draft.contract;
  return withClient(async client => {
    const [row] = await client.listWorkflows({ workflowName: legacy ? runWorkflowName : twinGenerationWorkflowName, workflowIDs: [id],
      status: "PENDING", loadInput: false, loadOutput: false, limit: 1 });
    const current = await runStatus(root);
    if (!row || current?.state !== (legacy ? legacyContractWaiting : twinContractWaiting) || current.contractDigest !== draft.digest || draft.digest !== input.data.digest)
      return [409, { error: "The twin contract changed or is not awaiting approval." }];
    await client.send(id, { ...input.data, by, at: new Date().toISOString() }, approvalTopic(twinContractGate),
      `console:${id}:twin-contract:${draft.digest}`);
    return [202, { approved: true }];
  });
}
