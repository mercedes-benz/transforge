// Binds the deferred live parity and promotion gates to one frozen commit.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { git, writeJson } from "./fsutil.ts";
import type { Stage } from "./types.ts";
type DeferredStage = Pick<Stage, "run"> & { esb: Pick<Stage["esb"], "receive"> };

/** Operator states and matching DBOS message topics for deferred parity. */
export const deferredParityWaiting = "waiting_deferred_parity";
export const deferredPromotionWaiting = "waiting_deferred_promotion";

/** Requires the candidate tree to remain clean and exactly at the verified commit. */
export function assertDeferredCandidate(runDir: string, sha: string) {
  const target = path.join(runDir, "target");
  if (!/^[0-9a-f]{40}$/.test(sha) || git(target, ["rev-parse", "--verify", "HEAD"]) !== sha ||
      git(target, ["status", "--porcelain", "--untracked-files=all"]))
    throw new Error("Deferred parity requires the exact clean frozen candidate.");
}

/** Saves the verified checkpoint and awaits a role-checked Console action on this run. */
export async function waitForDeferredParity(stage: DeferredStage, runDir: string, candidateSha: string,
  status: (state: string) => Promise<unknown>) {
  await stage.run("deferred-parity:record", async () => {
    assertDeferredCandidate(runDir, candidateSha);
    await writeJson(path.join(runDir, "receipts", "deferred-parity.json"), { candidateSha, parity: "deferred" });
  });
  await waitForDeferredApproval(stage, status, deferredParityWaiting);
}

/** Waits for an explicit operator action, never treating a timeout as consent. */
export async function waitForDeferredApproval(stage: DeferredStage, status: (state: string) => Promise<unknown>, topic: string) {
  await status(topic);
  const choice = await stage.esb.receive<{ by: string }>(topic, 604800);
  if (!choice?.by) throw new Error("Deferred parity requires operator approval.");
}
