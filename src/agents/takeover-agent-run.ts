// Requests a one-way suspension through the owned AgentRun resource.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { kubectl } from "./crossplane.ts";

const resourceName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const requestKey = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/);
const turnIdentity = z.object({ namespace: resourceName, name: resourceName, uid: z.uuid() }).strict();
const agentRun = z.object({
  metadata: z.object({ name: resourceName, namespace: resourceName, uid: z.uuid(),
    resourceVersion: z.string().min(1), deletionTimestamp: z.string().optional() }),
  spec: z.object({ quiesceRequest: requestKey.optional() }),
});

/** A successful request fences Job replacement after reconciliation; it is not proof of Pod exit. */
export async function requestAgentRunQuiesce(input: z.input<typeof turnIdentity>, request: string, control = kubectl) {
  const turn = turnIdentity.parse(input);
  const requestId = requestKey.parse(request);
  const resource = ["agentruns.tf4.transforge.io", turn.name, "-n", turn.namespace];
  const current = agentRun.parse(JSON.parse(await control(["get", ...resource, "-o", "json"])));
  if (current.metadata.uid !== turn.uid || current.metadata.name !== turn.name ||
      current.metadata.namespace !== turn.namespace || current.metadata.deletionTimestamp ||
      (current.spec.quiesceRequest && current.spec.quiesceRequest !== requestId))
    throw new Error("The AgentRun identity or quiesce request changed.");
  if (current.spec.quiesceRequest === requestId) return;
  await control(["patch", ...resource, "--type=json", "--patch-file=/dev/stdin"], JSON.stringify([
    { op: "test", path: "/metadata/uid", value: turn.uid },
    { op: "test", path: "/metadata/resourceVersion", value: current.metadata.resourceVersion },
    { op: "add", path: "/spec/quiesceRequest", value: requestId },
  ]));
}
