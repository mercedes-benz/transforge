// Resolves which scaling features a run may use: the project must opt in and the worker must advertise the capability.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { executionPolicy } from "../config/env.ts";
import type { Project } from "../project/schema.ts";

export interface EffectiveScaling {
  esb: boolean;
  sliceScheduler: "prefix" | "dag";
  maxParallelSlices: number;
  parityShards: number;
  batchedRepair: boolean;
  buildCache: boolean;
  contextManifest: boolean;
}

export function effectiveScaling(scaling: Project["scaling"], env: NodeJS.ProcessEnv = process.env,
  policy: Pick<ReturnType<typeof executionPolicy>, "limits"> = executionPolicy()): EffectiveScaling {
  const capability = (name: string) => env[name] === "1";
  const ceiling = policy.limits.maxParallelAgentRuns;
  return {
    esb: !!scaling?.esb && (env.TF4_ESB === "nats" || env.TF4_ESB === "memory"),
    sliceScheduler: scaling?.sliceScheduler === "dag" && capability("TF4_SCALING_DAG") ? "dag" : "prefix",
    maxParallelSlices: Math.min(scaling?.maxParallelSlices ?? ceiling, ceiling),
    parityShards: capability("TF4_SCALING_PARITY_SHARDS") ? scaling?.parityShards ?? 1 : 1,
    batchedRepair: !!scaling?.batchedRepair && capability("TF4_SCALING_BATCHED_REPAIR"),
    buildCache: !!scaling?.buildCache && capability("TF4_SCALING_BUILD_CACHE"),
    contextManifest: !!scaling?.contextManifest && capability("TF4_SCALING_CONTEXT_MANIFEST"),
  };
}
