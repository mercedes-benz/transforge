// Restarts a quiesced draft attempt at an approved verified wave boundary.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { archiveDigest, restoreWorkspaceArchive } from "../agents/workspace-transfer.ts";
import type { VerifiedCheckpoint } from "../esb/takeover-checkpoint.ts";
import { DbosWorkspaceFence } from "../esb/takeover-fence.ts";
import type { Esb } from "../esb/index.ts";
import { changedPaths, gitAsync, writeJson } from "./fsutil.ts";

export class CheckpointReplayRequested extends Error {
  constructor(readonly requestId: string) { super("The draft attempt is stopping for approved checkpoint replay."); }
}
export type DraftReplay = VerifiedCheckpoint & { requestId: string };

export function checkpointWave(checkpoint: VerifiedCheckpoint) {
  const match = /^enterprise:wave:([1-9][0-9]*):verify:[0-9]+$/.exec(checkpoint.gate);
  const through = Number(match?.[1]);
  if (!Number.isSafeInteger(through)) throw new Error("Invalid checkpoint continuation.");
  return through;
}

const ledgerEntry = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), commit: z.string().regex(/^[a-f0-9]{40}$/),
  status: z.literal("generated") });
export async function checkpointSlice(ledger: string, ordinal: number, id: string) {
  const row = ledgerEntry.parse(JSON.parse(await readFile(path.join(ledger, `${ordinal}.json`), "utf8")));
  if (row.id !== id) throw new Error("The checkpoint does not match the frozen slice plan.");
  return row.commit;
}

export async function restoreTakeoverCheckpoint(root: string, checkpoint: VerifiedCheckpoint) {
  const target = path.join(root, "target"), ledger = path.join(root, "inventory", "generation-slices");
  const directory = path.join(root, "takeover", "checkpoints");
  for (const location of [target, ledger, directory]) {
    if (await realpath(location) !== location) throw new Error("The checkpoint path is not contained by the run.");
  }
  const scratch = await mkdtemp(path.join(directory, ".restore-"));
  try {
    const candidate = path.join(scratch, "candidate.tar"), ledgerTar = path.join(directory, `${checkpoint.ledger}.tar`);
    await gitAsync(target, ["archive", "--format=tar", "--output", candidate, checkpoint.candidate]);
    if (await archiveDigest(candidate) !== checkpoint.archive ||
        await archiveDigest(path.join(directory, `${checkpoint.archive}.tar`)) !== checkpoint.archive ||
        changedPaths(target).length) throw new Error("The verified checkpoint candidate is not restorable.");
    const prefix = path.join(scratch, "prefix");
    await mkdir(prefix);
    await restoreWorkspaceArchive(prefix, ledgerTar, checkpoint.ledger);
    for (let index = 1; index <= checkpointWave(checkpoint); index++) {
      const row = ledgerEntry.parse(JSON.parse(await readFile(path.join(prefix, `${index}.json`), "utf8")));
      await gitAsync(target, ["merge-base", "--is-ancestor", row.commit, checkpoint.candidate]);
    }
    await gitAsync(target, ["switch", "--detach", checkpoint.candidate]);
    await restoreWorkspaceArchive(ledger, ledgerTar, checkpoint.ledger);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

export function replayableDraft<Args extends [{ esb?: Esb }, unknown, string, ...unknown[]], Verdict>(
  attempt: (replay: DraftReplay | undefined, ...args: Args) => Promise<Verdict>) {
  return async (...args: Args): Promise<Verdict> => {
    const [{ esb }, , root] = args;
    let replay: DraftReplay | undefined;
    for (;;) {
      try { return await attempt(replay, ...args); }
      catch (error) {
        if (!(error instanceof CheckpointReplayRequested) || !esb) throw error;
        const fence = new DbosWorkspaceFence().checkpointReplay, id = path.basename(root), request = error.requestId;
        const topic = `workspace-takeover:${request}`;
        for (let retry = 0; ; retry++) {
          const stopped = await esb.step(`${topic}:stopped:${retry}`, () => fence.acknowledgeStopped(id, request));
          const checkpoint = stopped ? await esb.step(`${topic}:checkpoint:${retry}`, () =>
            fence.restore(id, request, checkpoint => restoreTakeoverCheckpoint(root, checkpoint)).catch(() => undefined)) : undefined;
          if (checkpoint) {
            replay = { ...checkpoint, requestId: request };
            await esb.step(`${topic}:replaying`, () => writeJson(path.join(root, "workspace-takeover.json"),
              { requestId: request, state: "replaying-checkpoint" }));
            break;
          }
          await esb.receive(`${topic}:resume`, 60);
        }
      }
    }
  };
}
