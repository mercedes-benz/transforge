// Implements legacy replay allowlist.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { screenPath } from "../project/parity-schema.ts";
import { checkedReplayJson, replayDigest, type readReplayDraft } from "./legacy-replay-review.ts";

/** Defines crawl Waiting. */
export const crawlWaiting = "waiting_replay_allowlist";
/** Defines crawl Topic. */
export const crawlTopic = "replay_allowlist";
/** Defines discovery Path. */
export const discoveryPath = screenPath.refine(value => {
  try {
    const decoded = decodeURIComponent(value);
    if (/[\p{Cc}\\]/u.test(decoded) || /(?:^|[/?_.&=-])(?:log|sign)[_-]?out(?:$|[/?_.&=-])/i.test(decoded)) return false;
    return !/(?:[?&])(?:[^&=]*token|password|passwd|secret|credential|authorization|sessionid|jsessionid|api[_-]?key)=/i.test(decoded) &&
      !/;jsessionid=/i.test(decoded);
  } catch { return false; }
});
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const choice = z.strictObject({ actionId: z.string().regex(/^action:[a-f0-9]{64}$/), path: discoveryPath });
/** Defines crawl Submission. */
export const crawlSubmission = z.strictObject({
  stateVersion: hash, draftSha256: hash, approved: z.array(choice).max(2000),
});
const receiptSchema = crawlSubmission.extend({
  version: z.literal(1), runId: z.string(), by: z.string().min(1), at: z.iso.datetime(),
});
const stored = receiptSchema.extend({ sha256: hash });
const receiptFile = (root: string) => path.join(root, "replay-allowlist.json");

/** Returns approve Crawl. */
export function approveCrawl(draft: Awaited<ReturnType<typeof readReplayDraft>>, runId: string,
  input: z.infer<typeof crawlSubmission>, by: string, at: string) {
  if (input.draftSha256 !== draft.sha256 || new Set(input.approved.map(row => row.path)).size !== input.approved.length) return;
  const actions = new Map(draft.actions.map(item => [item.id, item]));
  if (input.approved.some(row => !actions.get(row.actionId)?.proposedDiscoveryPaths.includes(row.path))) return;
  const approved = [...input.approved].sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
  const payload = receiptSchema.parse({ version: 1, runId, by, at, ...input, approved });
  return { ...payload, sha256: replayDigest(payload) };
}

/** Read Crawl Approval. */
export async function readCrawlApproval(root: string, id: string) {
  try {
    const receipt = stored.parse(await checkedReplayJson(receiptFile(root)));
    if (receipt.runId !== id) throw new Error("Crawl approval belongs to a different run.");
    return receipt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Save Crawl Approval. */
export async function saveCrawlApproval(root: string, receipt: z.infer<typeof stored>) {
  await writeFile(receiptFile(root), JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
}
