// Sequences workspace capture behind a durable writer fence.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { Esb } from "../esb/index.ts";

export type TakeoverRequest = { runId: string; requestId: string; actor: string };
export type WriterFence = { id: string; writerIds: readonly string[] };
export type WorkspaceCapture = { sha256: string; checkpoint: string };
export const checkpointWarning = "Interrupted-turn edits may be lost when using the last verified checkpoint.";
export type Quiescence = {
  /** Observed under the dispatch fence after taking inventory of the root and all descendants. */
  fenceId: string;
  writers: readonly { id: string; state: "terminated" | "running" | "unknown" }[];
};

type Review = { requestId: string; actor: string; proceed: boolean };
type Paused = { state: "paused-for-takeover"; capture: WorkspaceCapture } |
  { state: "paused-capture-failed"; warning: typeof checkpointWarning } |
  { state: "paused-quiescence-failed" };

/**
 * The adapter owns the compare-and-set run fence and immutable artifacts.
 * A fence must stop dispatch before any running descendants are enumerated.
 * All writes, including replayed steps and child dispatch, must honor it.
 */
export interface TakeoverWorker {
  fenceWriters(request: TakeoverRequest): Promise<WriterFence>;
  /** Return all writer containers and their observed states; do not treat a missing Pod as terminated. */
  quiesce(request: TakeoverRequest, fence: WriterFence): Promise<Quiescence>;
  capture(request: TakeoverRequest, fence: WriterFence): Promise<WorkspaceCapture>;
  markPaused(request: TakeoverRequest, fence: WriterFence, result: Paused): Promise<void>;
  /** Verify the review actor and compare against the server-approved checkpoint. */
  restoreVerified(request: TakeoverRequest, fence: WriterFence, reviewer: string): Promise<WorkspaceCapture>;
}

export interface TakeoverResumeWorker {
  /** Reject unless the session owns the fence and all editor containers are gone. */
  closeEditor(request: TakeoverRequest, fence: WriterFence): Promise<void>;
  /** Persist the diff and authenticated actor before the workflow can continue. */
  recordWorkspaceDiff(request: TakeoverRequest, fence: WriterFence): Promise<void>;
  /** Re-enter the owning workflow's normal validation steps and release the fence. */
  reenterGates(request: TakeoverRequest, fence: WriterFence): Promise<void>;
}

/** No branch releases the fence. Resume must close the editor and record its edits first. */
export async function pauseForTakeover(esb: Pick<Esb, "step" | "receive">, request: TakeoverRequest, worker: TakeoverWorker) {
  const journal = `takeover:${request.requestId}`;
  const fence = await esb.step(`${journal}:fence`, () => worker.fenceWriters(request));
  const quiesced = await esb.step(`${journal}:quiesce`, async () => {
    try {
      const result = await worker.quiesce(request, fence);
      const expected = new Set(fence.writerIds);
      return result.fenceId === fence.id && expected.size > 0 &&
        expected.size === fence.writerIds.length && result.writers.length === expected.size &&
        result.writers.every(writer => writer.state === "terminated" && expected.delete(writer.id));
    } catch {
      return false;
    }
  });

  const paused = quiesced ? await esb.step(`${journal}:capture`, async (): Promise<Paused> => {
    try {
      return { state: "paused-for-takeover", capture: await worker.capture(request, fence) };
    } catch {
      return { state: "paused-capture-failed", warning: checkpointWarning };
    }
  }) : { state: "paused-quiescence-failed" } as const;
  await esb.step(`${journal}:paused`, async () => {
    await worker.markPaused(request, fence, paused);
    return true;
  });
  if (paused.state !== "paused-capture-failed") return paused;

  const review = await esb.receive<Review>(`${journal}:checkpoint-review`, 604800);
  if (review?.proceed !== true || review.requestId !== request.requestId ||
      typeof review.actor !== "string" || !review.actor.trim() || review.actor.length > 128) return paused;

  const restored = { state: "paused-for-takeover", capture: await esb.step(`${journal}:restore`, () =>
    worker.restoreVerified(request, fence, review.actor)) } as const;
  await esb.step(`${journal}:restored`, async () => {
    await worker.markPaused(request, fence, restored);
    return true;
  });
  return restored;
}

/** Does not re-enter validation if shutting down the editor or recording the diff fails. */
export async function resumeAfterTakeover(esb: Pick<Esb, "step">, request: TakeoverRequest, fence: WriterFence,
  worker: TakeoverResumeWorker) {
  const journal = `takeover:${request.requestId}`;
  await esb.step(`${journal}:close-editor`, async () => {
    await worker.closeEditor(request, fence);
    return true;
  });
  await esb.step(`${journal}:record-diff`, async () => {
    await worker.recordWorkspaceDiff(request, fence);
    return true;
  });
  await esb.step(`${journal}:reenter-gates`, async () => {
    await worker.reenterGates(request, fence);
    return true;
  });
}
