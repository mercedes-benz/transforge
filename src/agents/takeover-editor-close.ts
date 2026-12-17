// Closes request-bound editor Pods and reconciles abandoned editor leases.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { DbosWorkspaceFence } from "../esb/takeover-fence.ts";
import { releaseEditorPod, stopEditorPod } from "./takeover-editor-proof.ts";
import type { TakeoverRequest } from "./takeover-protocol.ts";

type Store = DbosWorkspaceFence["editorSessions"];
type Control = Parameters<typeof stopEditorPod>[1];

export function editorClose(store: Store, control: Control) {
  const pending = new Map<string, ReturnType<typeof close>>();
  async function close(request: TakeoverRequest, reason: "resume" | "expiry") {
    const row = await store.beginClose(request, reason);
    if (!row?.pod_uid) return;
    const proof = row.terminal ?? await stopEditorPod({ namespace: row.namespace, session: row.session, uid: row.pod_uid },
      control, proof => store.recordStopped(request, proof));
    await releaseEditorPod(proof, control);
    return proof;
  }
  async function reconcile() {
    const requests = await store.due();
    for (const request of requests.slice(0, 4)) void stop(request, "expiry").catch(() => {});
  }
  async function stop(request: TakeoverRequest, reason: "resume" | "expiry") {
    const key = JSON.stringify([request.runId, request.requestId, request.actor]);
    let task = pending.get(key);
    if (task) {
      const proof = await task;
      if (proof || reason === "expiry") return proof;
    }
    task = close(request, reason);
    pending.set(key, task);
    try { return await task; }
    finally { if (pending.get(key) === task) pending.delete(key); }
  }
  return { close: stop, reconcile };
}
