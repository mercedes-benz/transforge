// Implements replay allowlist.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { IncomingMessage } from "node:http";
import { approveCrawl, crawlSubmission, crawlTopic, crawlWaiting, readCrawlApproval, saveCrawlApproval } from "../engine/legacy-replay-allowlist.ts";
import { readReplayDraft } from "../engine/legacy-replay-review.ts";
import { withClient } from "../esb/dbos.ts";
import { lockRunAction } from "./actions.ts";
import { containedFile, runStatus } from "./artifacts.ts";
import { timeline } from "./runtime.ts";
import { stateVersion } from "./summary.ts";

/** Returns replay Allowlist Route. */
export async function replayAllowlistRoute(req: IncomingMessage, repo: string, root: string, id: string,
  by: string, canApprove: boolean, body: (req: IncomingMessage, limit: number) => Promise<unknown>): Promise<[number, object]> {
  if (!await containedFile(root, "inventory/replay-manifest-draft.json")) return [404, { error: "Replay draft is not available." }];
  if (req.method === "GET") {
    const [draft, receipt] = await Promise.all([readReplayDraft(root), readCrawlApproval(root, id)]);
    return [200, { draft, receipt, phase: "allowlist" }];
  }
  if (!canApprove) return [403, { error: "Only approvers can allow legacy requests." }];
  const input = crawlSubmission.safeParse(await body(req, 1_000_000));
  if (!input.success) return [400, { error: "Invalid crawl allowlist." }];
  return await lockRunAction(id, async (): Promise<[number, object]> => {
    const [workflow, status, draft] = await Promise.all([timeline(repo, id), runStatus(root), readReplayDraft(root)]);
    if (workflow?.state !== "PENDING" || status?.state !== crawlWaiting || stateVersion(id, workflow, status) !== input.data.stateVersion)
      return [409, { error: "The run changed." }];
    const reviewed = approveCrawl(draft, id, input.data, by, new Date().toISOString());
    if (!reviewed) return [409, { error: "A URL is stale, duplicated, or not proposed for that action." }];
    const existing = await readCrawlApproval(root, id);
    if (existing && (existing.by !== by || existing.stateVersion !== reviewed.stateVersion ||
          existing.draftSha256 !== reviewed.draftSha256 || JSON.stringify(existing.approved) !== JSON.stringify(reviewed.approved)))
      return [409, { error: "The crawl allowlist is already locked." }];
    if (!existing) await saveCrawlApproval(root, reviewed);
    const sha256 = (existing ?? reviewed).sha256;
    await withClient(client => client.send(id, { sha256 }, crawlTopic, sha256));
    return [202, { sha256 }];
  }) ?? [409, { error: "Another run action is in progress." }];
}
