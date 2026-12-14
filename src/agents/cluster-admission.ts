// Reserves cluster AgentRun capacity for newly admitted workflows only.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import { z } from "zod";
import { configuredAdmission, type ClusterAdmission } from "../esb/cluster-admission.ts";
import { awaitAgentRunCapacity } from "./agentrun-wait.ts";

type Control = (args: string[]) => Promise<string>;
const current = new AsyncLocalStorage<string>();
let config: ReturnType<typeof configuredAdmission>;
const lock = "tf4:cluster-admission:agent";
const list = z.object({ items: z.array(z.object({
  metadata: z.object({ name: z.string() }),
  status: z.object({ phase: z.string().optional() }).optional(),
})) });
const resourceKey = (namespace: string, name: string) => `${namespace}/${name}`;

export function admittedWorkflow<A extends { clusterAdmitted?: boolean; runId: string }, R>(work: (input: A) => Promise<R>) {
  return (input: A) => input.clusterAdmitted ? current.run(input.runId, () => work(input)) : work(input);
}

async function agentCapacity(coordinator: ClusterAdmission, namespaces: string[], control: Control,
  request?: { namespace: string; name: string }, client?: PoolClient, readOnly = false) {
  if (request && !namespaces.includes(request.namespace)) throw new Error("AgentRun namespace is not enrolled in cluster admission.");
  const check = async (db: PoolClient) => {
    const policy = await coordinator.policy(db);
    const { rows } = await db.query<{ namespace: string; name: string }>("SELECT namespace, name FROM public.tf4_admission_agent");
    const observed = await Promise.all(namespaces.map(async ns => {
      const reply = await control(["get", "agentruns.tf4.transforge.io", "-n", ns, "-o", "json", "--request-timeout=8s"]);
      return list.parse(JSON.parse(reply)).items.map(item => ({
        namespace: ns, name: item.metadata.name, active: !["Succeeded", "Failed"].includes(item.status?.phase ?? ""),
      }));
    }));
    const resources = observed.flat();
    const known = new Set(resources.map(row => resourceKey(row.namespace, row.name)));
    const reserved = new Set(rows.map(row => resourceKey(row.namespace, row.name)).filter(key => !known.has(key)));
    for (const row of rows) if (!readOnly && known.has(resourceKey(row.namespace, row.name)))
      await db.query("DELETE FROM public.tf4_admission_agent WHERE namespace = $1 AND name = $2", [row.namespace, row.name]);
    const own = request && resourceKey(request.namespace, request.name);
    if (own && (reserved.has(own) || known.has(own))) return true;
    const active = new Set(resources.filter(row => row.active).map(row => resourceKey(row.namespace, row.name)));
    if (new Set([...reserved, ...active]).size >= policy.agent_cap) return false;
    if (request)
      await db.query("INSERT INTO public.tf4_admission_agent (namespace, name) VALUES ($1, $2)", [request.namespace, request.name]);
    return true;
  };
  if (!client) return coordinator.exclusively(lock, check);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lock]);
  return check(client);
}

export const reserveAgent = (coordinator: ClusterAdmission, namespaces: string[], namespace: string, name: string, control: Control) =>
  agentCapacity(coordinator, namespaces, control, { namespace, name });

export const agentCapacityAvailable = (coordinator: ClusterAdmission, namespaces: string[], control: Control, client: PoolClient) =>
  agentCapacity(coordinator, namespaces, control, undefined, client);

export async function inspectLaunchCapacity(control: Control) {
  const settings = configuredAdmission();
  if (!settings) throw new Error("Cluster admission is not enabled.");
  const { coordinator, namespaces } = settings;
  try {
    return await coordinator.exclusively("tf4:cluster-admission:launch", async db => {
      const policy = await coordinator.policy(db);
      const active = await coordinator.count(policy);
      const held = policy.held_scopes.includes(coordinator.scope);
      const { rowCount } = await db.query("SELECT 1 FROM public.tf4_admission_launch WHERE state IN ('queued', 'reserved') LIMIT 1");
      const agentAvailable = await agentCapacity(coordinator, namespaces, control, undefined, db, true);
      return { held, active, projectCap: policy.project_cap, agentCap: policy.agent_cap,
        queued: Boolean(rowCount), agentAvailable };
    });
  } finally { await settings.close(); }
}

export async function withAgentAdmission<T>(namespace: string, name: string, control: Control, apply: () => Promise<T>) {
  if (!current.getStore()) return apply();
  config ??= configuredAdmission();
  if (!config) throw new Error("An admitted workflow requires an admission-enabled worker.");
  const { coordinator, namespaces } = config;
  for (;;) {
    if (await reserveAgent(coordinator, namespaces, namespace, name, control).catch(() => false)) break;
    await awaitAgentRunCapacity();
  }
  const result = await apply();
  await coordinator.exclusively(lock, db =>
    db.query("DELETE FROM public.tf4_admission_agent WHERE namespace = $1 AND name = $2", [namespace, name])).catch(() => {});
  return result;
}
