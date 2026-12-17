// Freezes the project's parity threshold at run start and records which SSIM minimum a run used.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import path from "node:path";
import type { Esb } from "../esb/index.ts";
import type { ResolvedProject } from "../project/resolve.ts";
import { writeJson } from "./fsutil.ts";

type Threshold = NonNullable<ResolvedProject["project"]["parityThreshold"]>;
export const parityThresholdStep = "parity:threshold";

/** Returns the effective SSIM minimum and where it comes from. */
export const effectiveParityThreshold = (resolved: ResolvedProject) => {
  const playbookMinSsim = resolved.playbook.interactiveParity?.minSsim;
  const override = resolved.project.parityThreshold;
  return { minSsim: override?.minSsim ?? playbookMinSsim, source: override ? "project" as const : "playbook" as const, playbookMinSsim,
    ...(override && { by: override.by, at: override.at }) };
};

/** Records the project's threshold override in a durable step so recovery and retries keep the value the run started with. */
export async function freezeParityThreshold<R extends ResolvedProject>(esb: Pick<Esb, "step">, resolved: R): Promise<R> {
  if (!resolved.playbook.interactiveParity) return resolved;
  const frozen = await esb.step(parityThresholdStep, async () => (resolved.project.parityThreshold ?? null) as Threshold | null);
  return { ...resolved, project: { ...resolved.project, parityThreshold: frozen ?? undefined } };
}

/** Returns the resolved project without the parity threshold, for digests that must not change when it does. */
export function withoutParityThreshold<R extends ResolvedProject>(resolved: R): R {
  const { parityThreshold: _threshold, ...project } = resolved.project;
  void _threshold;
  return { ...resolved, project };
}

/** Writes the run's parity threshold receipt. */
export async function recordParityThreshold(runDir: string, resolved: ResolvedProject) {
  const effective = effectiveParityThreshold(resolved);
  if (effective.minSsim !== undefined) await writeJson(path.join(runDir, "receipts", "parity-threshold.json"), effective);
}
