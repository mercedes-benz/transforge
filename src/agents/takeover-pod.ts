// Retains and verifies the exact writer Pod before recording takeover termination.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { requestAgentRunQuiesce } from "./takeover-agent-run.ts";
import { assertCredentialFreeTakeoverPod, WorkspaceTakeoverCredentialsDenied } from "./takeover-credentials.ts";

const label = "tf4.transforge.io/agentrun-uid";
const finalizer = "tf4.transforge.io/takeover-proof";
const name = z.string().max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
const uid = z.uuid();
const metadata = z.object({ uid, name, namespace: name, resourceVersion: z.string().min(1),
  deletionTimestamp: z.string().optional(), labels: z.record(z.string(), z.string()).default({}),
  finalizers: z.array(z.string()).default([]) });
const owner = z.object({ uid, name, kind: z.string(), controller: z.boolean().optional() });
const containerStatus = z.object({ name, state: z.object({
  terminated: z.object({ exitCode: z.number().int(), finishedAt: z.iso.datetime(), reason: z.string().optional() }).optional(),
}) });
const podSchema = z.object({
  metadata: metadata.extend({ ownerReferences: z.array(owner).default([]) }),
  spec: z.looseObject({ containers: z.array(z.looseObject({ name })), initContainers: z.array(z.looseObject({ name })).default([]) }),
  status: z.object({ phase: z.string().optional(), containerStatuses: z.array(containerStatus).default([]),
    initContainerStatuses: z.array(containerStatus).default([]) }).default(() => ({
      containerStatuses: [], initContainerStatuses: [],
    })),
});
const jobSchema = z.object({ metadata,
  spec: z.object({ suspend: z.boolean().optional() }),
  status: z.object({ active: z.number().default(0),
    conditions: z.array(z.object({ type: z.string(), status: z.string() })).default([]) })
    .default(() => ({ active: 0, conditions: [] })),
});
const runSchema = z.object({ metadata, status: z.object({ jobUid: uid }), spec: z.object({ runtime: z.string() }) });
export const pinnedPod = z.object({ jobUid: uid, podUid: uid, podName: name });
export const terminatedPod = pinnedPod.extend({ resourceVersion: z.string().min(1),
  credentialFree: z.literal(true).optional(),
  phase: z.enum(["Succeeded", "Failed"]), containers: z.array(z.object({
    name, exitCode: z.number().int(), finishedAt: z.iso.datetime(),
  })).min(1) });
export type PinnedPod = z.infer<typeof pinnedPod>;
export type TerminatedPod = z.infer<typeof terminatedPod>;
export type ProofStore = {
  read(): Promise<{ pin: PinnedPod; terminal: TerminatedPod | null } | undefined>;
  pin(value: PinnedPod): Promise<void>;
  record(value: TerminatedPod): Promise<void>;
};
type Control = (args: string[], input?: string) => Promise<string>;
type RegisteredTurn = { name: string; namespace: string; uid: string };

function terminal(pod: z.infer<typeof podSchema>, pin: PinnedPod) {
  if (pod.status.phase !== "Succeeded" && pod.status.phase !== "Failed") return;
  const expected = new Set([...pod.spec.containers, ...pod.spec.initContainers].map(container => container.name));
  const statuses = [...pod.status.containerStatuses, ...pod.status.initContainerStatuses];
  if (statuses.length !== expected.size) return;
  const containers = statuses.flatMap(({ name, state: { terminated } }) =>
    terminated && terminated.reason !== "ContainerStatusUnknown" && expected.delete(name)
      ? [{ name, exitCode: terminated.exitCode, finishedAt: terminated.finishedAt }] : []);
  if (!containers.length || expected.size) return;
  return terminatedPod.parse({ ...pin, phase: pod.status.phase, resourceVersion: pod.metadata.resourceVersion, containers,
    credentialFree: true });
}

async function inventory(turn: RegisteredTurn, control: Control) {
  const turnName = name.parse(turn.name), namespace = name.parse(turn.namespace), turnUid = uid.parse(turn.uid);
  const get = async (resource: string, key: string) => JSON.parse(await control(
    ["get", resource, key, "-n", namespace, "-o", "json", "--request-timeout=10s"]));
  const run = runSchema.parse(await get("agentruns.tf4.transforge.io", turnName));
  if (run.metadata.uid !== turnUid || run.metadata.namespace !== namespace || run.metadata.name !== turnName ||
      run.metadata.deletionTimestamp) throw new Error("The AgentRun identity changed before takeover.");
  const jobName = name.parse(turnName + "-job"), jobUid = run.status.jobUid;
  const getJob = async () => {
    const job = jobSchema.parse(await get("jobs", jobName));
    if (job.metadata.uid !== jobUid || job.metadata.namespace !== namespace || job.metadata.name !== jobName ||
        job.metadata.deletionTimestamp) throw new Error("The AgentRun Job identity changed during takeover.");
    return job;
  };
  const getPods = async () => {
    const { items } = z.object({ items: z.array(podSchema) }).parse(JSON.parse(await control(
      ["get", "pods", "-n", namespace, "-l", `batch.kubernetes.io/controller-uid=${jobUid}`, "-o", "json", "--request-timeout=10s"])));
    if (items.length > 1 || items.some(pod => pod.metadata.namespace !== namespace || pod.metadata.labels[label] !== turnUid ||
        pod.metadata.ownerReferences.filter(ref => ref.controller).length !== 1 ||
        !pod.metadata.ownerReferences.some(ref => ref.controller && ref.kind === "Job" && ref.uid === jobUid && ref.name === jobName)))
      throw new Error("Unexpected AgentRun Pod inventory.");
    return items[0];
  };
  return { namespace, run, jobUid, getJob, getPods };
}

export async function eligibleTakeoverPod(turn: RegisteredTurn, control: Control): Promise<PinnedPod> {
  const { run, jobUid, getJob, getPods } = await inventory(turn, control);
  const job = await getJob(), pod = await getPods();
  assertCredentialFreeTakeoverPod(run.spec.runtime, pod?.spec);
  if (!pod || job.spec.suspend || pod.metadata.deletionTimestamp || pod.status.phase !== "Running" ||
      pod.metadata.finalizers.includes(finalizer)) throw new Error("The Pod is not available for takeover.");
  return { jobUid, podUid: pod.metadata.uid, podName: pod.metadata.name };
}

export async function stopAgentRunPod(turn: RegisteredTurn, request: string,
  store: ProofStore, control: Control, timing = { timeoutMs: 90_000, pollMs: 1000 }): Promise<TerminatedPod> {
  const { namespace, run, jobUid, getJob, getPods } = await inventory(turn, control);
  const patchFinalizers = async (pod: z.infer<typeof podSchema>, finalizers: string[]) => {
    await control(["patch", "pods", pod.metadata.name, "-n", namespace, "--type=json",
      "--patch-file=/dev/stdin", "--request-timeout=10s"], JSON.stringify([
      { op: "test", path: "/metadata/uid", value: pod.metadata.uid },
      { op: "test", path: "/metadata/resourceVersion", value: pod.metadata.resourceVersion },
      { op: "add", path: "/metadata/finalizers", value: finalizers },
    ]));
  };
  const checkPod = (pod: z.infer<typeof podSchema>, pin: PinnedPod) => {
    if (pod.metadata.uid !== pin.podUid || pod.metadata.name !== pin.podName)
      throw new Error("The retained AgentRun Pod was replaced.");
    return pod;
  };
  const suspended = (job: z.infer<typeof jobSchema>) => job.spec.suspend === true && job.status.active === 0 &&
    job.status.conditions.some(condition => condition.type === "Suspended" && condition.status === "True");
  const release = async (pin: PinnedPod) => {
    for (let attempt = 1; ; attempt++) {
      if (!suspended(await getJob())) throw new Error("The Job is no longer suspended.");
      const retained = await getPods();
      if (!retained || !checkPod(retained, pin).metadata.finalizers.includes(finalizer)) return;
      try {
        await patchFinalizers(retained, retained.metadata.finalizers.filter(key => key !== finalizer));
        return;
      } catch (error) {
        if (attempt === 3) throw error;
      }
    }
  };
  const saved = await store.read();
  if (saved && saved.pin.jobUid !== jobUid) throw new Error("The recorded AgentRun Job was replaced.");
  if (saved?.terminal) {
    if (!saved.terminal.credentialFree || run.spec.runtime !== "fake") throw new WorkspaceTakeoverCredentialsDenied();
    await release(saved.pin);
    return saved.terminal;
  }
  const job = await getJob();
  let pod = await getPods();
  if (!pod) throw new Error("The AgentRun Pod is missing without termination evidence.");
  assertCredentialFreeTakeoverPod(run.spec.runtime, pod.spec);
  const pin = saved?.pin ?? { jobUid, podUid: pod.metadata.uid, podName: pod.metadata.name };
  checkPod(pod, pin);
  if (!pod.metadata.finalizers.includes(finalizer)) {
    if (job.spec.suspend || pod.metadata.deletionTimestamp || pod.status.phase !== "Running")
      throw new Error("Cannot retain a Pod after termination has begun.");
    await store.pin(pin);
    await patchFinalizers(pod, [...pod.metadata.finalizers, finalizer]);
  } else if (!saved) {
    throw new Error("The Pod has a takeover finalizer without a registered request.");
  }
  await requestAgentRunQuiesce(turn, request, control);
  const deadline = Date.now() + timing.timeoutMs;
  for (;;) {
    const currentJob = await getJob();
    pod = await getPods();
    if (!pod || !checkPod(pod, pin).metadata.finalizers.includes(finalizer))
      throw new Error("The Pod disappeared before its termination was recorded.");
    assertCredentialFreeTakeoverPod(run.spec.runtime, pod.spec);
    const proof = terminal(pod, pin);
    if (proof && suspended(currentJob)) {
      await store.record(proof);
      await release(pin);
      return proof;
    }
    if (Date.now() >= deadline) throw new Error("Timed out waiting for the retained AgentRun Pod to terminate.");
    await setTimeout(timing.pollMs);
  }
}
