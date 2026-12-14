// Runs the existing operator gates before attaching live parity.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { captureLegacyLayouts } from "./legacy-layout-context.ts";
import type { LayoutContext } from "./legacy-template-closure.ts";
import { recordReplayDiscovery } from "./legacy-replay-discovery.ts";
import { crawlTopic, crawlWaiting, readCrawlApproval } from "./legacy-replay-allowlist.ts";
import { readReplayApproval, replayTopic, replayWaiting } from "./legacy-replay-review.ts";
import type { RunArgs, Stage } from "./types.ts";

/** Locks the crawl allowlist and replay manifest for this run. */
export async function reviewLegacyReplay(stage: Stage, runId: string, runDir: string,
  draft: Parameters<typeof recordReplayDiscovery>[2], status: (state: string) => Promise<unknown>,
  session?: string, operator?: NonNullable<RunArgs["options"]>["operator"], layoutContext?: LayoutContext) {
  await status(crawlWaiting);
  const crawlSignal = await stage.esb.receive<{ sha256: string }>(crawlTopic, 604800);
  const crawlPaths = await stage.run("legacy:lock-crawl-allowlist", async () => {
    const receipt = await readCrawlApproval(runDir, runId);
    if (!receipt || crawlSignal?.sha256 !== receipt.sha256 || receipt.draftSha256 !== draft.sha256 ||
        receipt.approved.some(row => !draft.actions.some(action =>
          action.id === row.actionId && action.proposedDiscoveryPaths.includes(row.path))))
      throw new Error("A reviewed crawl allowlist is required.");
    return receipt.approved.map(row => row.path);
  });
  if (!session) return;
  await status("discovering_legacy");
  const discovery = await stage.run("legacy:replay-discovery", () =>
    recordReplayDiscovery(runDir, session, draft, crawlPaths, operator?.crawlPageLimit));
  await status(replayWaiting);
  const signal = await stage.esb.receive<{ sha256: string }>(replayTopic, 604800);
  const approved = await stage.run("legacy:lock-replay", async () => {
    const receipt = await readReplayApproval(runDir, runId);
    if (!receipt || signal?.sha256 !== receipt.sha256 || receipt.draftSha256 !== draft.sha256 ||
        receipt.discoverySha256 !== discovery.sha256) throw new Error("A reviewed replay manifest is required.");
    return receipt;
  });
  await stage.run("legacy:layout", () => captureLegacyLayouts(runDir, session, approved, layoutContext));
  return approved;
}
