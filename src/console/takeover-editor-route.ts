// Opens and resumes an isolated editor for the authenticated takeover owner.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { kubectl } from "../agents/crossplane.ts";
import { recordTakeoverDiff } from "../agents/takeover-diff.ts";
import type { editorClose } from "../agents/takeover-editor-close.ts";
import { editorPodAddress } from "../agents/takeover-editor-proof.ts";
import { editorArchiveDirectory, exportEditorVolume, seedEditorVolume } from "../agents/takeover-editor-volume.ts";
import type { TakeoverRequest } from "../agents/takeover-protocol.ts";
import type { DbosWorkspaceFence } from "../esb/takeover-fence.ts";
import { containedFile, runDirectory } from "./artifacts.ts";
import { body, type JsonRouteResponse } from "./server-http.ts";

const captured = z.object({ state: z.literal("paused-for-takeover"), requestId: z.uuid(), sha256: z.hash("sha256") });
const payload = z.strictObject({ requestId: z.uuid() });
const actions = ["workspace-editor-open", "workspace-editor-resume"];
type EditorRouteOptions = {
  runs: string; image: string; consoleNamespace: string; origin: string;
  authorize(req: IncomingMessage, runId: string): Promise<{ subject: string } | undefined>;
  wake(runId: string, requestId: string): Promise<void>;
  fence: DbosWorkspaceFence;
  close: ReturnType<typeof editorClose>["close"];
};

async function readCapture(root: string) {
  const file = await containedFile(root, "workspace-takeover.json");
  if (!file) return;
  try {
    const result = captured.safeParse(JSON.parse(await readFile(file, "utf8")));
    if (result.success) return result.data;
  } catch { return; }
}

export function editorRoute(deps: EditorRouteOptions) {
  const { fence } = deps, store = fence.editorSessions;
  const config = { consoleNamespace: deps.consoleNamespace, image: deps.image };
  function volume(row: { namespace: string; session: string }) {
    return { ...config, namespace: row.namespace, session: row.session };
  }
  async function open(request: TakeoverRequest, directory: string, sha256: string) {
    const session = request.requestId.replaceAll("-", "");
    const row = await store.reserve(request, `tf4-editor-${session}`, session);
    if (!row || row.capture_sha !== sha256 || row.closing_reason || row.expired) return false;
    if (row.pod_uid) return true;
    const uid = await seedEditorVolume(volume(row), directory, sha256);
    return store.bind(request, uid);
  }
  async function resume(request: TakeoverRequest, directory: string, sha256: string) {
    const row = await store.inspect(request);
    if (!row?.pod_uid || row.capture_sha !== sha256)
      return store.resumeRecorded(request);
    const proof = await deps.close(request, "resume");
    if (!proof) return false;
    const resumeSha = await exportEditorVolume(volume(row), directory);
    const diffSha = await recordTakeoverDiff(directory, sha256, resumeSha);
    await fence.recordWorkspaceResume(request, sha256, resumeSha, diffSha);
    return true;
  }
  return {
    async action(req: IncomingMessage, action: string, runId: string): Promise<JsonRouteResponse | undefined> {
      if (!actions.includes(action)) return;
      if (req.method !== "POST") return [405, { error: "Method not allowed." }];
      if (req.headers.origin !== deps.origin) return [403, { error: "A same-origin workspace editor request is required." }];
      const input = payload.safeParse(await body(req));
      if (!input.success) return [400, { error: "Invalid workspace editor request." }];
      const admin = await deps.authorize(req, runId);
      if (!admin) return [403, { error: "A project-admin entitlement is required for workspace takeover." }];
      const { requestId } = input.data, request = { runId, requestId, actor: admin.subject };
      const root = await runDirectory(deps.runs, runId), capture = root ? await readCapture(root) : undefined;
      if (!root || capture?.requestId !== requestId) return [409, { error: "No verified workspace capture is available." }];
      const opening = action === "workspace-editor-open";
      try {
        const directory = await editorArchiveDirectory(root, requestId);
        if (!await (opening ? open(request, directory, capture.sha256) : resume(request, directory, capture.sha256)))
          return [409, { error: "Workspace editor evidence does not match the active takeover and actor." }];
        if (!opening) await deps.wake(runId, requestId);
      } catch {
        return [409, { error: "Workspace editor operation could not be verified. The run remains paused until recovery is recorded." }];
      }
      return [202, { state: opening ? "editor-opening" : "resume-recorded", requestId }];
    },
    async status(req: IncomingMessage, runId: string, root: string) {
      const capture = await readCapture(root);
      if (!capture) return;
      const admin = await deps.authorize(req, runId);
      if (!admin) return;
      const request = { runId, requestId: capture.requestId, actor: admin.subject };
      const row = await store.inspect(request);
      if (!row) {
        const state = await store.resumeRecorded(request) ? "resume-recorded" : await store.canOpen(request) ? "captured" : undefined;
        if (state) return { requestId: capture.requestId, state };
        return;
      }
      const ready = row.pod_uid && !row.closing_reason && !row.expired && await editorPodAddress(
        { namespace: row.namespace, session: row.session, uid: row.pod_uid }, kubectl).catch(() => undefined);
      return { requestId: capture.requestId, state: row.terminal ? "closed" : row.closing_reason || row.expired ? "closing" :
        ready ? "ready" : "opening" };
    },
  };
}
