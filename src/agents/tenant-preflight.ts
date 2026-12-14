// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";

export const isolationError = "The tenant runtime is not ready: required isolation controls are missing or not enforced.";
const namespaceId = z.string().max(63).regex(/^tf4-tenant-[a-z0-9]+(?:-[a-z0-9]+)*$/);
const count = z.union([z.string().regex(/^[1-9][0-9]*$/), z.number().int().positive()]);
const quota = z.object({ status: z.object({ hard: z.object({
  pods: count, "count/jobs.batch": count, "count/agentruns.tf4.transforge.io": count,
  "requests.cpu": z.string().min(1), "requests.memory": z.string().min(1),
  "limits.cpu": z.string().min(1), "limits.memory": z.string().min(1),
}) }) });
const resourceLimit = z.object({ cpu: z.string().min(1), memory: z.string().min(1) });
const limits = z.object({ spec: z.object({ limits: z.array(z.object({
  type: z.literal("Container"), default: resourceLimit, defaultRequest: resourceLimit, max: resourceLimit,
})).min(1) }) });
const network = z.object({ spec: z.object({ podSelector: z.strictObject({}), policyTypes: z.array(z.enum(["Ingress", "Egress"])).length(2)
  .refine(types => new Set(types).size === 2), ingress: z.tuple([]).optional(), egress: z.tuple([]).optional() }) });
const ready = z.object({ ready: z.literal(true) });
const agentPolicy = z.object({ status: ready, spec: z.object({ rules: z.array(z.object({
  name: z.enum(["restrict-agentrun", "restrict-asset-composition"]), validate: z.object({ failureAction: z.literal("Enforce") }),
})).length(2).refine(rules => new Set(rules.map(({ name }) => name)).size === 2) }) });
const signaturePolicy = z.object({ status: ready, spec: z.object({
  failurePolicy: z.literal("Fail").optional(),
  webhookConfiguration: z.object({ failurePolicy: z.literal("Fail").optional() }).optional(),
  rules: z.array(z.object({
  verifyImages: z.array(z.object({ failureAction: z.literal("Enforce"), required: z.literal(true),
    verifyDigest: z.literal(true), mutateDigest: z.literal(false), attestors: z.array(z.unknown()).min(1) })).min(1).optional(),
})).refine(rules => rules.some(rule => rule.verifyImages)) }) });

export async function requireTenantIsolation(env: NodeJS.ProcessEnv, control: (args: string[]) => Promise<string>) {
  const namespace = env.TF4_AGENT_NAMESPACE;
  if (!namespace?.startsWith("tf4-tenant-")) return;
  try {
    namespaceId.parse(namespace);
    if (!env.TF4_AGENT_COMPOSITION || ["agentrun-job", "agentrun-aks-workspace"].includes(env.TF4_AGENT_COMPOSITION))
      throw new Error("Tenant composition is not configured.");
    const check = async (schema: z.ZodType, kind: string, name: string) => schema.parse(JSON.parse(
      await control(["get", kind, name, "-n", namespace, "-o", "json", "--request-timeout=5s"])));
    await Promise.all([
      check(quota, "resourcequota", "tenant"),
      check(limits, "limitrange", "tenant"),
      check(network, "networkpolicy", "tenant-deny"),
      check(agentPolicy, "policy.kyverno.io", "tenant-agentrun"),
      ...(env.TF4_AGENT_WORKSPACE === "ephemeral" ? [check(signaturePolicy, "policy.kyverno.io", "tf4-verify-images")] : []),
    ]);
  } catch { throw new Error(isolationError); }
}
