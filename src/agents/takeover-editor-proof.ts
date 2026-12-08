// Verifies that the exact retained editor Pod no longer writes to its claim.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { setTimeout } from "node:timers/promises";
import { z } from "zod";

export const editorFinalizer = "tf4.transforge.io/editor-proof";
const namespace = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const session = z.string().regex(/^[a-f0-9]{32}$/);
const identity = z.strictObject({ namespace, session, uid: z.uuid() });
type Identity = z.infer<typeof identity>;
type Control = (args: string[], input?: string) => Promise<string>;
const pod = z.object({
  metadata: z.object({
    uid: z.uuid(), name: z.string(), namespace, resourceVersion: z.string().min(1),
    labels: z.record(z.string(), z.string()), finalizers: z.array(z.string()).default([]), deletionTimestamp: z.string().optional(),
  }),
  spec: z.object({ activeDeadlineSeconds: z.number().int().positive(),
    containers: z.tuple([z.object({ name: z.literal("editor") })]),
    initContainers: z.array(z.never()).default([]).refine(list => list.length === 0),
    ephemeralContainers: z.array(z.never()).default([]).refine(list => list.length === 0),
  }),
  status: z.object({ phase: z.string().optional(), podIP: z.string().optional(), containerStatuses: z.array(z.object({
    name: z.string(), ready: z.boolean().optional(), state: z.object({ terminated: z.object({
      exitCode: z.number().int(), finishedAt: z.iso.datetime(), reason: z.string().optional(),
    }).optional() }),
  })).default([]) }).optional(),
});
export const editorTermination = identity.extend({
  resourceVersion: z.string().min(1), phase: z.enum(["Failed", "Succeeded"]),
  exitCode: z.number().int(), finishedAt: z.iso.datetime(),
});

function retainedEditor(input: Identity, control: Control) {
  const id = identity.parse(input), name = `tf4-editor-${id.session}`;
  const request = ["pod", name, "-n", id.namespace, "--request-timeout=5s"];
  return {
    id,
    async read() {
      const raw = await control(["get", ...request, "--ignore-not-found", "-o", "json"]);
      if (!raw.trim()) return;
      const current = pod.parse(JSON.parse(raw));
      if (current.metadata.uid !== id.uid || current.metadata.name !== name ||
          current.metadata.namespace !== id.namespace || current.metadata.labels["tf4.transforge.io/editor-session"] !== id.session)
        throw new Error("The retained editor Pod was replaced.");
      return current;
    },
    patch(current: z.infer<typeof pod>, operation: { op: "replace" | "add"; path: string; value: unknown }) {
      return control(["patch", ...request, "--type=json", "--patch-file=/dev/stdin"], JSON.stringify([
        { op: "test", path: "/metadata/uid", value: id.uid },
        { op: "test", path: "/metadata/resourceVersion", value: current.metadata.resourceVersion },
        operation,
      ]));
    },
  };
}

export async function editorPodAddress(input: Identity, control: Control) {
  const current = await retainedEditor(input, control).read();
  if (!current || current.metadata.deletionTimestamp || !current.metadata.finalizers.includes(editorFinalizer) ||
      current.status?.phase !== "Running" || current.status.containerStatuses.length !== 1) return;
  const [container] = current.status.containerStatuses;
  if (container?.name === "editor" && container.ready && !container.state.terminated) return current.status.podIP;
}

export async function stopEditorPod(input: Identity, control: Control,
  record: (proof: z.infer<typeof editorTermination>) => Promise<void>, timing = { timeoutMs: 60_000, pollMs: 1000 }) {
  const editor = retainedEditor(input, control);
  const deadline = performance.now() + timing.timeoutMs;
  for (;;) {
    const current = await editor.read();
    if (!current?.metadata.finalizers.includes(editorFinalizer))
      throw new Error("Missing retained editor Pod without termination evidence.");
    const { phase, containerStatuses } = current.status ?? {};
    if ((phase === "Succeeded" || phase === "Failed") && containerStatuses?.length === 1) {
      const status = containerStatuses[0];
      if (status?.name === "editor" && status.state.terminated &&
          status.state.terminated.reason !== "ContainerStatusUnknown") {
        const { exitCode, finishedAt } = status.state.terminated;
        const proof = editorTermination.parse({ ...editor.id, resourceVersion: current.metadata.resourceVersion,
          phase, exitCode, finishedAt });
        await record(proof);
        return proof;
      }
    }
    if (phase !== "Succeeded" && phase !== "Failed" && current.spec.activeDeadlineSeconds > 1)
      await editor.patch(current, { op: "replace", path: "/spec/activeDeadlineSeconds", value: 1 });
    if (performance.now() >= deadline) throw new Error("Timed out waiting for the retained editor Pod to terminate.");
    await setTimeout(timing.pollMs);
  }
}

export async function releaseEditorPod(proof: z.infer<typeof editorTermination>, control: Control) {
  const { namespace, session, uid } = editorTermination.parse(proof);
  const editor = retainedEditor({ namespace, session, uid }, control);
  const current = await editor.read();
  if (!current?.metadata.finalizers.includes(editorFinalizer)) return;
  await editor.patch(current, { op: "add", path: "/metadata/finalizers",
    value: current.metadata.finalizers.filter(key => key !== editorFinalizer) });
}
