// Journals takeover interruption and restores only a request-authorized archive.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { constants, copyFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { InterruptedAgentTurn, type TakeoverBudgetEstimate } from "../agents/agent.ts";
import { checkpointWarning } from "../agents/takeover-protocol.ts";
import { archiveWorkspace, restoreWorkspaceArchive, sealWorkspaceArchive } from "../agents/workspace-transfer.ts";
import { checkpointUnavailable } from "../esb/takeover-checkpoint.ts";
import { DbosWorkspaceFence } from "../esb/takeover-fence.ts";
import { gitAsync, writeJson } from "./fsutil.ts";
import { CheckpointReplayRequested } from "./takeover-replay.ts";
import type { Stage } from "./types.ts";

export type RecoveredTakeover = { archive: string; sha256: string; estimate: TakeoverBudgetEstimate };
const archiveName = (root: string, sha: string) => {
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("Invalid verified workspace digest.");
  return path.join(root, `${sha}.tar`);
};

export async function retainVerifiedTakeoverCheckpoint<T extends { failures: readonly string[] }>(runDir: string,
  gate: string, candidate: string, verdict: T): Promise<T> {
  if (verdict.failures.length || process.env.TF4_WORKSPACE_TAKEOVER_FENCE !== "1") return verdict;
  if (!/^[a-f0-9]{40}$/.test(candidate)) throw new Error("Invalid verified candidate identity.");
  const directory = path.join(runDir, "takeover", "checkpoints"), ledger = path.join(runDir, "inventory", "generation-slices");
  const [archive, ledgerDigest] = await Promise.all([
    sealWorkspaceArchive(directory, file => gitAsync(path.join(runDir, "target"), ["archive", "--format=tar", "--output", file, candidate]).then(() => {})),
    sealWorkspaceArchive(directory, file => archiveWorkspace(ledger, file)),
  ]);
  await new DbosWorkspaceFence().recordVerifiedCheckpoint(path.basename(runDir), { gate, candidate, archive, ledger: ledgerDigest });
  return verdict;
}

async function containedDirectory(root: string, directory: string) {
  if (!directory.startsWith(root + path.sep) || path.resolve(directory) !== directory ||
      await realpath(directory) !== directory) throw new Error("The takeover workspace is not contained by this run.");
  return directory;
}

export async function takeoverStep<T extends string>(stage: Pick<Stage, "run"> & Partial<Pick<Stage, "esb">>, runDir: string, name: string,
  work: (recovered?: RecoveredTakeover) => Promise<T>): Promise<T> {
  if (process.env.TF4_WORKSPACE_TAKEOVER_FENCE !== "1") return stage.run(name, () => work());
  const esb = stage.esb;
  if (!esb) throw new Error("Workspace takeover requires a durable stage.");
  const result = await stage.run(name, async () => {
    try { return await work(); }
    catch (error) {
      if (!(error instanceof InterruptedAgentTurn) || !error.budgetEstimate || !error.workspace) throw error;
      return { interruption: { requestId: error.requestId, turnDir: error.turnDir, workspace: error.workspace,
        estimate: error.budgetEstimate } };
    }
  });
  if (typeof result === "string") return result;
  const { requestId, turnDir, workspace, estimate } = result.interruption;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(requestId) || estimate.requestId !== requestId)
    throw new Error("Invalid takeover interruption identity.");
  const id = path.basename(runDir), fence = new DbosWorkspaceFence(), topic = `workspace-takeover:${requestId}`;
  const directory = path.join(runDir, "takeover", requestId);
  await esb.step(`${topic}:capture`, async () => {
    const sha256 = await fence.recordWorkspaceCapture(id, requestId, estimate.podUid, async () => {
      try {
        const safeWorkspace = await containedDirectory(runDir, workspace);
        const safeTurn = await containedDirectory(runDir, turnDir);
        return await sealWorkspaceArchive(directory, async archive => {
          if (process.env.TF4_AGENT_WORKSPACE !== "ephemeral") return archiveWorkspace(safeWorkspace, archive);
          const source = path.join(safeTurn, "workspace.result.tar");
          if (!(await lstat(source)).isFile()) throw new Error("Workspace export is not a regular file.");
          await copyFile(source, archive, constants.COPYFILE_EXCL);
        });
      } catch { return null; }
    });
    const fallback = sha256 ? undefined : await fence.checkpointSelection(id, requestId);
    const checkpointAvailable = Boolean(fallback?.checkpoint?.gate.startsWith("enterprise:wave:"));
    await writeJson(path.join(runDir, "workspace-takeover.json"), { requestId, state: sha256 ? "paused-for-takeover" : "paused-capture-failed",
      ...(sha256 ? { sha256 } : { warning: checkpointWarning, checkpointAvailable, fallbackUnavailable: checkpointAvailable
        ? undefined : checkpointUnavailable }), stage: name });
    return true;
  });
  for (let attempt = 0; ; attempt++) {
    if (await esb.step(`${topic}:checkpoint-approval:${attempt}`, () => fence.checkpointReplay.approved(id, requestId)))
      throw new CheckpointReplayRequested(requestId);
    const sha256 = await esb.step(`${topic}:rehydrate:${attempt}`, async () =>
      fence.applyWorkspaceResume(id, requestId, async sha => restoreWorkspaceArchive(
        await containedDirectory(runDir, workspace), archiveName(directory, sha), sha)));
    if (sha256) return stage.run(`${name}:resumed:${requestId}`, () => work({ archive: archiveName(directory, sha256), sha256, estimate }));
    await esb.receive(`${topic}:resume`, 86_400);
  }
}
