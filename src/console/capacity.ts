// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { runId } from "./artifacts.ts";
import { inClusterCapacity } from "./capacity-kube.ts";
import { quantity } from "./metrics.ts";

const metadata = z.object({ name: z.string(), labels: z.record(z.string(), z.string()).optional(),
  annotations: z.record(z.string(), z.string()).optional(), deletionTimestamp: z.string().optional() });
const resources = z.object({ requests: z.object({ cpu: z.string().optional() }).optional() });
const container = z.object({ resources: resources.optional(), restartPolicy: z.string().optional() });
const node = z.object({ metadata, spec: z.object({ unschedulable: z.boolean().optional(), providerID: z.string().optional() }).default({}),
  status: z.object({ allocatable: z.object({ cpu: z.string() }).optional(),
    conditions: z.array(z.object({ type: z.string(), status: z.string() })).optional() }).default({}) });
const pod = z.object({ metadata: metadata.extend({ ownerReferences: z.array(z.object({
  kind: z.string(), name: z.string(), controller: z.boolean().optional(),
})).optional() }), spec: z.object({ nodeName: z.string().optional(), containers: z.array(container),
  initContainers: z.array(container).optional(), resources: resources.optional(),
  overhead: z.object({ cpu: z.string().optional() }).optional() }),
  status: z.object({ phase: z.string().optional() }).default({}) });
const agent = z.object({ metadata, spec: z.object({ runtime: z.string(), runDir: z.string() }),
  status: z.object({ phase: z.string().optional(), succeeded: z.number().optional(), failed: z.number().optional() }).optional() });
const terminal = (phase?: string) => phase === "Succeeded" || phase === "Failed";
const cpu = (value?: string) => quantity(value ?? "0", "cpu") ?? 0;
const requested = (row: z.infer<typeof pod>["spec"]) => {
  let sidecars = 0, init = 0;
  for (const item of row.initContainers ?? []) {
    const request = cpu(item.resources?.requests?.cpu);
    init = Math.max(init, sidecars + request);
    if (item.restartPolicy === "Always") sidecars += request;
  }
  const app = row.containers.reduce((sum, item) => sum + cpu(item.resources?.requests?.cpu), sidecars);
  return (row.resources?.requests?.cpu === undefined ? Math.max(app, init) : cpu(row.resources.requests.cpu)) + cpu(row.overhead?.cpu);
};
const safeName = (name?: string) => name && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(name) ? name : undefined;
const poolLabel = (labels?: Record<string, string>) => labels?.["kubernetes.azure.com/agentpool"] ?? labels?.agentpool;
const empty = () => ({ running: 0, pending: 0, podsRunning: 0, podsPending: 0 });
const counts = (rows: Iterable<ReturnType<typeof empty>>) => {
  const result = empty();
  for (const row of rows) {
    result.running += row.running; result.pending += row.pending;
    result.podsRunning += row.podsRunning; result.podsPending += row.podsPending;
  }
  return result;
};

type Read = NonNullable<ReturnType<typeof inClusterCapacity>>;

export function capacitySnapshot(input: Awaited<ReturnType<Read>>, env: NodeJS.ProcessEnv, at: number) {
  const nodes = node.array().parse(input.nodes), pods = pod.array().parse(input.pods), agents = agent.array().parse(input.agents);
  const kind = nodes.map(row => /^kind:\/\/[^/]+\/([^/]+)\//.exec(row.spec.providerID ?? "")?.[1]).find(Boolean);
  const aks = nodes.some(row => poolLabel(row.metadata.labels) || row.spec.providerID?.startsWith("azure://"));
  const runtime = aks ? "AKS" : kind ? "kind" : "Kubernetes";
  const cluster = safeName(aks ? env.TF4_AZURE_CLUSTER : kind);
  const pools = new Map<string, { name: string; nodes: number; ready: number; allocatable: number; min?: number; max?: number }>();
  const schedulable = new Set<string>();
  let allocatable = 0;
  for (const row of nodes) {
    const { name, labels, annotations } = row.metadata;
    const key = safeName(poolLabel(labels)) ?? (kind ? safeName(name) : undefined) ?? "Unassigned";
    const pool = pools.get(key) ?? { name: key, nodes: 0, ready: 0, allocatable: 0 };
    pool.nodes++;
    const isReady = row.status.conditions?.some(condition => condition.type === "Ready" && condition.status === "True");
    if (isReady) pool.ready++;
    pool.allocatable += cpu(row.status.allocatable?.cpu);
    for (const bound of ["min", "max"] as const) {
      const label = `cluster-autoscaler.kubernetes.io/${bound}-size`;
      const value = annotations?.[label] ?? labels?.[label];
      if (value && /^\d{1,5}$/.test(value)) pool[bound] = Number(value);
    }
    pools.set(key, pool);
    if (isReady && !row.spec.unschedulable && !row.metadata.deletionTimestamp) {
      schedulable.add(name);
      allocatable += cpu(row.status.allocatable?.cpu);
    }
  }
  const activePods = pods.filter(row => !terminal(row.status.phase));
  const requestedCpu = activePods.reduce((sum, row) => sum +
    (row.spec.nodeName && schedulable.has(row.spec.nodeName) ? requested(row.spec) : 0), 0);
  const jobPods = new Map<string, ReturnType<typeof empty>>();
  for (const row of activePods) {
    if (row.metadata.deletionTimestamp) continue;
    const job = row.metadata.ownerReferences?.find(ref => ref.controller && ref.kind === "Job")?.name;
    if (!job || row.metadata.labels?.["tf4.transforge.io/runtime"] !== "codex") continue;
    const present = jobPods.get(job) ?? empty();
    if (row.status.phase === "Running") present.podsRunning++;
    if (row.status.phase === "Pending") present.podsPending++;
    jobPods.set(job, present);
  }
  const byRun = new Map<string, ReturnType<typeof empty>>();
  const activeAgentsByRun = new Map<string, number>();
  let totalActiveAgents = 0;
  for (const row of agents) {
    if (row.metadata.deletionTimestamp || terminal(row.status?.phase) ||
      row.status?.phase === "Quiescing" || row.status?.succeeded || row.status?.failed) continue;
    const id = runId.safeParse(row.spec.runDir.split("/")[0]).data;
    if (id) {
      totalActiveAgents++;
      activeAgentsByRun.set(id, (activeAgentsByRun.get(id) ?? 0) + 1);
    }
    if (row.spec.runtime !== "codex" || !id) continue;
    const present = jobPods.get(`${row.metadata.name}-job`) ?? empty();
    present.running = present.podsRunning ? 1 : 0;
    present.pending = present.running ? 0 : 1;
    byRun.set(id, counts([byRun.get(id) ?? empty(), present]));
  }
  const activeJobs = new Set(activePods.flatMap(row => {
    const job = row.metadata.labels?.["batch.kubernetes.io/job-name"] ??
      row.metadata.ownerReferences?.find(ref => ref.controller && ref.kind === "Job")?.name;
    return job && !row.metadata.deletionTimestamp ? [job] : [];
  })).size;
  return { at, namespace: input.namespace, runtime, cluster, nodes: nodes.length, ready: schedulable.size, allocatable, requested: requestedCpu,
    pools: [...pools.values()].sort((a, b) => a.name.localeCompare(b.name)), byRun,
    activeAgentsByRun, totalActiveAgents, activeJobs };
}

type Snapshot = ReturnType<typeof capacitySnapshot>;
const interval = 30_000;
const maxSamples = 20;
export async function capacityView(history: readonly Snapshot[], allowed: (id: string) => Promise<boolean>, admin: boolean) {
  const now = history.at(-1);
  if (!now) return { available: false as const };
  const ids = [...new Set(history.flatMap(sample => [...sample.byRun.keys()]))];
  const visible = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 8) await Promise.all(ids.slice(offset, offset + 8).map(async id => {
    if (await allowed(id).catch(() => false)) visible.add(id);
  }));
  const scoped = (sample: Snapshot) => counts([...sample.byRun].filter(([id]) => visible.has(id)).map(([, row]) => row));
  const { byRun, activeAgentsByRun, totalActiveAgents, activeJobs, ...current } = now;
  void activeAgentsByRun; void totalActiveAgents; void activeJobs;
  return { available: true as const, ...current, runners: scoped(now), ...(admin && { namespaceRunners: counts(byRun.values()) }),
    history: history.map(sample => ({ at: sample.at, nodes: sample.nodes, runners: scoped(sample).running })) };
}

export function clusterCapacity(env: NodeJS.ProcessEnv, read = inClusterCapacity(env), clock = Date.now) {
  const history: Snapshot[] = [];
  let active: Promise<void> | undefined, next = 0, available = false;
  function sample() {
    if (!read) return;
    if (active || clock() < next) return active;
    next = clock() + interval;
    active = read().then(input => {
      history.push(capacitySnapshot(input, env, clock()));
      if (history.length > maxSamples) history.shift();
      available = true;
    }).catch(() => { available = false; }).finally(() => { active = undefined; });
    return active;
  }
  const timer = read ? setInterval(() => { void sample(); }, interval).unref() : undefined;
  return {
    async view(allowed: (id: string) => Promise<boolean>, admin: boolean) {
      await sample();
      return capacityView(available ? history.slice() : [], allowed, admin);
    },
    async counts(id: string) {
      await sample();
      const now = available ? history.at(-1) : undefined;
      if (!now) return { workersActive: null, runWorkersActive: null, jobsActive: null };
      return {
        workersActive: now.totalActiveAgents,
        runWorkersActive: now.activeAgentsByRun.get(id) ?? 0,
        jobsActive: now.activeJobs,
      };
    },
    close() { clearInterval(timer); },
  };
}
