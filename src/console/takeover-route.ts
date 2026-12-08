// Starts a workspace takeover only for explicitly entitled project administrators.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { kubectl } from "../agents/crossplane.ts";
import { editorClose } from "../agents/takeover-editor-close.ts";
import { editorPodAddress } from "../agents/takeover-editor-proof.ts";
import { eligibleTakeoverPod } from "../agents/takeover-pod.ts";
import { checkpointWarning } from "../agents/takeover-protocol.ts";
import { checkpointUnavailable } from "../esb/takeover-checkpoint.ts";
import { withClient } from "../esb/dbos.ts";
import { DbosWorkspaceFence } from "../esb/takeover-fence.ts";
import { runWorkflowName } from "../engine/run.ts";
import { containedFile } from "./artifacts.ts";
import type { consoleAuth } from "./auth.ts";
import { timeline } from "./runtime.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";
import { editorRoute } from "./takeover-editor-route.ts";

type Dependencies = {
  authenticateProjectAdmin: ReturnType<typeof consoleAuth>["authenticateProjectAdmin"];
  run: (id: string) => Promise<Pick<NonNullable<Awaited<ReturnType<typeof timeline>>>, "project" | "state" | "workflowName"> | undefined>;
  start: DbosWorkspaceFence["requestTakeover"];
};

export function takeoverRoute(repo: string, enabled: boolean, auth: Pick<Dependencies, "authenticateProjectAdmin">,
  config?: { runs: string; image: string; consoleNamespace: string; origin: string }) {
  const fence = new DbosWorkspaceFence();
  const deps = {
    authenticateProjectAdmin: auth.authenticateProjectAdmin,
    run: (runId: string) => timeline(repo, runId),
    start: fence.requestTakeover.bind(fence),
    approve: fence.checkpointReplay.approve,
    wake: async (runId: string, requestId: string) => {
      await withClient(client => client.send(runId, {}, `workspace-takeover:${requestId}:resume`, `checkpoint:${requestId}`));
    },
  };
  const start = (req: IncomingMessage, action: string | undefined, id: string) => action === "workspace-takeover-checkpoint"
    ? workspaceCheckpointApproval(req, id, enabled, deps)
    : workspaceTakeoverStart(req, action, id, enabled, deps);
  const editor = editorClose(fence.editorSessions, kubectl);
  async function editorTarget(req: IncomingMessage, runId: string, requestId: string) {
    const run = enabled && await deps.run(runId);
    if (!run || !run.project || run.state !== "PENDING" || run.workflowName !== runWorkflowName) return;
    const admin = await auth.authenticateProjectAdmin(req, run.project);
    if (!admin) return;
    const request = { runId, requestId, actor: admin.subject }, store = fence.editorSessions;
    const row = await store.inspect(request);
    if (!row?.pod_uid || row.expired || row.closing_reason) return;
    const identity = { namespace: row.namespace, session: row.session, uid: row.pod_uid };
    const ip = await editorPodAddress(identity, kubectl);
    if (!ip) return;
    return { ip, async active(touch: boolean) {
      if ((await auth.authenticateProjectAdmin(req, run.project!))?.subject !== admin.subject) return false;
      const current = await (touch ? store.touch(request) : store.inspect(request));
      return !!current && !current.expired && !current.closing_reason && current.pod_uid === identity.uid &&
        await editorPodAddress(identity, kubectl) === ip;
    } };
  }
  const lifecycle = enabled && config ? editorRoute({ ...config, fence, close: editor.close,
    async authorize(req, runId) {
      const run = await deps.run(runId);
      if (run?.project && run.state === "PENDING" && run.workflowName === runWorkflowName)
        return (await auth.authenticateProjectAdmin(req, run.project)) ?? undefined;
    },
    async wake(runId, requestId) {
      await withClient(client => client.send(runId, {}, `workspace-takeover:${requestId}:resume`, `editor:${requestId}`));
    },
  }) : undefined;
  return { start, lifecycle, denial: (id: string) => fence.takeoverDenial(id), reconcileEditors: editor.reconcile, editorTarget };
}

export async function canStartTakeover(req: IncomingMessage, run: Awaited<ReturnType<Dependencies["run"]>>,
  enabled: boolean, auth: Pick<Dependencies, "authenticateProjectAdmin">) {
  return !!(enabled && run?.project && run.state === "PENDING" && run.workflowName === runWorkflowName &&
    await auth.authenticateProjectAdmin(req, run.project));
}

const requestIdentity = z.uuid();
const captureFailed = z.object({ state: z.literal("paused-capture-failed"), fallbackUnavailable: z.literal(checkpointUnavailable).optional(),
  requestId: requestIdentity, checkpointAvailable: z.boolean().optional() });
export async function takeoverCaptureWarning(root: string) {
  const file = await containedFile(root, "workspace-takeover.json");
  if (!file) return;
  try {
    const record = captureFailed.safeParse(JSON.parse(await readFile(file, "utf8")));
    if (record.success) return { warning: checkpointWarning, reason: record.data.fallbackUnavailable,
      approvalRequestId: record.data.checkpointAvailable ? record.data.requestId : undefined };
  } catch { return; }
}

export async function workspaceCheckpointApproval(req: IncomingMessage, runId: string, enabled: boolean,
  deps: Pick<Dependencies, "run" | "authenticateProjectAdmin"> & {
    approve: DbosWorkspaceFence["checkpointReplay"]["approve"];
    wake: (runId: string, requestId: string) => Promise<void>;
  }): Promise<JsonRouteResponse> {
  if (req.method !== "POST") return [405, { error: "Method not allowed." }];
  if (!enabled) return [404, { error: "Workspace takeover is unavailable." }];
  const payload = z.strictObject({ requestId: requestIdentity }).safeParse(await body(req));
  if (!payload.success) return [400, { error: "Invalid checkpoint approval request." }];
  const run = await deps.run(runId);
  const admin = run?.project && await deps.authenticateProjectAdmin(req, run.project);
  if (!admin) return [403, { error: "A project-admin entitlement is required for workspace takeover." }];
  const { requestId } = payload.data;
  if (run.state !== "PENDING" || run.workflowName !== runWorkflowName || !await deps.approve({ runId, requestId, actor: admin.subject }))
    return [409, { error: "No verified checkpoint is available for this takeover request and actor." }];
  await deps.wake(runId, requestId);
  return [202, { state: "checkpoint-approved", requestId }];
}

export async function workspaceTakeoverStart(req: IncomingMessage, action: string | undefined, runId: string,
  enabled: boolean, deps: Dependencies): Promise<JsonRouteResponse | undefined> {
  if (action !== "workspace-takeover") return;
  if (req.method !== "POST") return [405, { error: "Method not allowed." }];
  if (!enabled) return [404, { error: "Workspace takeover is unavailable." }];
  if (!z.strictObject({}).safeParse(await body(req)).success)
    return [400, { error: "Invalid workspace takeover request." }];
  const run = await deps.run(runId);
  const admin = run?.project && await deps.authenticateProjectAdmin(req, run.project);
  if (!admin) return [403, { error: "A project-admin entitlement is required for workspace takeover." }];
  if (run.state !== "PENDING" || run.workflowName !== runWorkflowName)
    return [409, { error: "Workspace takeover requires a running conversion." }];
  const result = await deps.start({ runId, requestId: randomUUID(), actor: admin.subject }, turn =>
    eligibleTakeoverPod(turn, kubectl));
  return result.state === "denied" ? [409, { error: result.reason }] : [202, result];
}
