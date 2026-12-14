// Implements best-effort gate.verify wake-up hints for each verification round.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import { changedModules } from "../checks/build-cache.ts";
import { dedupeId, sharedBus } from "../esb/bus/index.ts";
import type { Stage } from "./types.ts";

/** Returns a publisher that reports what changed since the previous verified candidate; it never delays or fails a run. */
export function gateVerifyPublisher(stage: Pick<Stage, "scaling">, runDir: string, targetDir: string) {
  let previous: string | undefined;
  return (candidateSha: string, round: number) => {
    const from = previous;
    previous = candidateSha;
    if (!stage.scaling?.esb) return;
    const runId = path.basename(runDir);
    void sharedBus().then(bus => bus?.publish("gate.verify", runId, { candidateSha, round, changed: changedModules(targetDir, from, candidateSha) },
      dedupeId(runId, "gate", candidateSha, round))).catch(() => {});
  };
}
