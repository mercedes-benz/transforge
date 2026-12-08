// Implements replay review.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { withClient } from "../esb/dbos.ts";
import { crawlWaiting } from "../engine/legacy-replay-allowlist.ts";
import { approveReplay, readReplayApproval, replayInputs, replaySubmission, replayTopic, replayWaiting, saveReplayApproval } from "../engine/legacy-replay-review.ts";
import { lockRunAction } from "./actions.ts";
import { containedFile, runStatus } from "./artifacts.ts";
import { replayAllowlistRoute } from "./replay-allowlist.ts";
import { timeline } from "./runtime.ts";
import { stateVersion } from "./summary.ts";

/** Returns replay Review Route. */
export async function replayReviewRoute(req: IncomingMessage, repo: string, root: string, id: string,
  by: string, canApprove: boolean, body: (req: IncomingMessage, limit: number) => Promise<unknown>): Promise<[number, object]> {
  if (req.method !== "GET" && req.method !== "POST") return [405, { error: "Unsupported method." }];
  if ((await runStatus(root))?.state === crawlWaiting)
    return replayAllowlistRoute(req, repo, root, id, by, canApprove, body);
  const files = await Promise.all(["replay-manifest-draft.json", "replay-discovery.json"].map(name => containedFile(root, `inventory/${name}`)));
  if (files.some(file => !file)) return [404, { error: "Replay draft is not available." }];
  if (req.method === "GET") {
    const inputs = await replayInputs(root);
    const receipt = await readReplayApproval(root, id);
    return [200, { ...inputs, receipt }];
  }
  if (!canApprove) return [403, { error: "Only approvers can lock a replay manifest." }];
  const input = replaySubmission.safeParse(await body(req, 500_000));
  if (!input.success) return [400, { error: "Invalid replay manifest." }];
  return await lockRunAction(id, async (): Promise<[number, object]> => {
    const [workflow, status, inputs] = await Promise.all([timeline(repo, id), runStatus(root), replayInputs(root)]);
    if (workflow?.state !== "PENDING" || status?.state !== replayWaiting || stateVersion(id, workflow, status) !== input.data.stateVersion)
      return [409, { error: "The run changed." }];
    const reviewed = approveReplay(inputs, id, input.data, by, new Date().toISOString());
    if (!reviewed) return [409, { error: "A mapping is stale, duplicated, or outside authenticated discovery." }];
    const existing = await readReplayApproval(root, id);
    if (existing && (existing.by !== by || existing.stateVersion !== reviewed.stateVersion ||
          existing.draftSha256 !== reviewed.draftSha256 || existing.discoverySha256 !== reviewed.discoverySha256 ||
          JSON.stringify(existing.screenMappings) !== JSON.stringify(reviewed.screenMappings) ||
          JSON.stringify(existing.actionMappings) !== JSON.stringify(reviewed.actionMappings) ||
          JSON.stringify(existing.mutations) !== JSON.stringify(reviewed.mutations)))
      return [409, { error: "The replay manifest is already locked." }];
    if (!existing) await saveReplayApproval(root, reviewed);
    const sha256 = (existing ?? reviewed).sha256;
    await withClient(client => client.send(id, { sha256 }, replayTopic, sha256));
    return [202, { sha256 }];
  }) ?? [409, { error: "Another run action is in progress." }];
}
