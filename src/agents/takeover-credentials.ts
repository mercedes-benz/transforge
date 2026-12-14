// Restricts workspace handoff to a recognized credential-free AgentRun Pod.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

export const credentialedTakeoverReason = "Take over is unavailable: the AgentRun Pod received credentials or could not be verified as credential-free.";

const environment = z.strictObject({ name: z.string(), value: z.string() }).refine(({ name, value }) =>
  (name === "TF4_RUNTIME" && value === "fake") || (name === "RAW_TOKEN_BUDGET" && /^\d+$/.test(value)));
const container = z.object({ name: z.literal("agent"), env: z.array(environment),
  envFrom: z.array(z.never()).max(0).optional() }).refine(({ env }) =>
  env.length === 2 && new Set(env.map(item => item.name)).size === 2);
const volume = z.union([
  z.strictObject({ name: z.enum(["input", "workspace", "output"]), hostPath: z.object({ path: z.string().regex(/^\/tf4-runs\//) }) }),
  z.strictObject({ name: z.enum(["assets", "skills"]), configMap: z.object({ name: z.string() }) }),
  z.strictObject({ name: z.enum(["display", "target-scratch"]), emptyDir: z.object({}) }),
]);
const fakePod = z.object({
  automountServiceAccountToken: z.literal(false),
  containers: z.tuple([container]),
  initContainers: z.array(z.never()).max(0).optional(),
  ephemeralContainers: z.array(z.never()).max(0).optional(),
  volumes: z.array(volume),
}).refine(({ volumes }) => {
  const skills = volumes.find(item => item.name === "skills");
  const assets = volumes.find(item => item.name === "assets");
  return !skills || ("configMap" in skills && assets && "configMap" in assets && skills.configMap.name === assets.configMap.name);
});

export class WorkspaceTakeoverCredentialsDenied extends Error {
  constructor() { super(credentialedTakeoverReason); }
}

export function assertCredentialFreeTakeoverPod(runtime: string, spec: unknown) {
  if (runtime !== "fake" || !fakePod.safeParse(spec).success) throw new WorkspaceTakeoverCredentialsDenied();
}
