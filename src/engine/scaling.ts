// Resolves which scaling features a run may use: every feature is on unless the project opts out, and the worker must advertise the capability.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { executionPolicy } from "../config/env.ts";
import { turboScaling, type Project } from "../project/schema.ts";
import { writeJson } from "./fsutil.ts";

export interface EffectiveScaling {
  esb: boolean;
  sliceScheduler: "prefix" | "dag";
  maxParallelSlices: number;
  parityShards: number;
  batchedRepair: boolean;
  buildCache: boolean;
  contextManifest: boolean;
}

/** The worker capability variables are the deployment-level kill switch for each feature. */
export function effectiveScaling(scaling: Project["scaling"], env: NodeJS.ProcessEnv = process.env,
  policy: Pick<ReturnType<typeof executionPolicy>, "limits"> = executionPolicy()): EffectiveScaling {
  const settings = scaling ?? turboScaling;
  const capability = (name: string) => env[name] === "1";
  const ceiling = policy.limits.maxParallelAgentRuns;
  return {
    esb: settings.esb && (env.TF4_ESB === "nats" || env.TF4_ESB === "memory"),
    sliceScheduler: settings.sliceScheduler === "dag" && capability("TF4_SCALING_DAG") ? "dag" : "prefix",
    maxParallelSlices: Math.min(settings.maxParallelSlices ?? ceiling, ceiling),
    parityShards: capability("TF4_SCALING_PARITY_SHARDS") ? settings.parityShards : 1,
    batchedRepair: settings.batchedRepair && capability("TF4_SCALING_BATCHED_REPAIR"),
    buildCache: settings.buildCache && capability("TF4_SCALING_BUILD_CACHE"),
    contextManifest: settings.contextManifest && capability("TF4_SCALING_CONTEXT_MANIFEST"),
  };
}

const receiptFile = (runDir: string) => path.join(runDir, "receipts", "scaling.json");
const receipt = z.strictObject({ esb: z.boolean(), sliceScheduler: z.enum(["prefix", "dag"]), maxParallelSlices: z.int().min(1).max(32),
  parityShards: z.int().min(1).max(16), batchedRepair: z.boolean(), buildCache: z.boolean(), contextManifest: z.boolean() });

/**
 * Returns the scaling a run uses. A recorded receipt wins; a run that was already prepared before receipts existed keeps
 * every feature off, as it did when it started; only a run that has not started computes the current settings.
 */
export async function frozenScaling(runDir: string, scaling: Project["scaling"], env = process.env, policy?: Parameters<typeof effectiveScaling>[2]) {
  const recorded = await readFile(receiptFile(runDir), "utf8").then(text => receipt.parse(JSON.parse(text)), (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (recorded) return recorded;
  return existsSync(path.join(runDir, "target")) ? effectiveScaling(undefined, {}, policy) : effectiveScaling(scaling, env, policy);
}

/** Records the scaling a run started with, once. */
export async function recordScaling(runDir: string, scaling: EffectiveScaling) {
  if (!existsSync(receiptFile(runDir))) await writeJson(receiptFile(runDir), scaling);
}
