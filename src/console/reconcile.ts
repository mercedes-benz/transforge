// Implements reconcile.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { z } from "zod";
import { agentRunApi, kubectl, managedTakeoverAnnotation } from "../agents/crossplane.ts";
import { withClient } from "../esb/dbos.ts";

const resource = "agentruns.tf4.transforge.io";
const namespace = "tf4";
const timeout = "--request-timeout=10s";
const terminal = new Set(["SUCCESS", "ERROR", "CANCELLED", "MAX_RECOVERY_ATTEMPTS_EXCEEDED"]);
const claimList = z.object({ items: z.array(z.object({
  metadata: z.object({
    name: z.string().regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/),
    uid: z.string().min(1),
    deletionTimestamp: z.string().optional(),
    annotations: z.record(z.string(), z.string()).optional(),
  }),
  spec: z.object({ runDir: z.string(), quiesceRequest: z.string().optional() }),
})) });
const readWorkflows = (ids: string[]) => withClient(client => client.listWorkflows({
  workflowIDs: ids, loadInput: false, loadOutput: false,
}));

/** Reconcile Stale Agent Runs. */
export async function reconcileStaleAgentRuns(control = kubectl,
  workflows: (ids: string[]) => Promise<{ workflowID: string; status: string }[]> = readWorkflows) {
  const claims = claimList.parse(JSON.parse(await control([timeout, "get", resource, "-n", namespace, "-o", "json"])));
  const candidates = claims.items.flatMap(({ metadata, spec }) => {
    const id = /^([A-Za-z0-9][A-Za-z0-9_-]*)\/agent\/\d+-[^/]+$/.exec(spec.runDir)?.[1];
    return id && !metadata.deletionTimestamp && !spec.quiesceRequest &&
      metadata.annotations?.["crossplane.io/paused"] !== "true" && metadata.annotations?.[managedTakeoverAnnotation] !== "true" ?
      [{ id, metadata }] : [];
  });
  const ids = [...new Set(candidates.map(claim => claim.id))];
  const statuses = new Map<string, string>();
  for (let start = 0; start < ids.length; start += 200) {
    for (const row of await workflows(ids.slice(start, start + 200))) statuses.set(row.workflowID, row.status);
  }
  const stale = candidates.filter(({ id }) => !statuses.has(id) || terminal.has(statuses.get(id)!));
  const missing = stale.filter(({ id }) => !statuses.has(id)).length;
  let deleted = 0;
  for (const { metadata } of stale) {
    const uri = `/apis/${agentRunApi}/namespaces/${namespace}/agentruns/${metadata.name}`;
    const body = JSON.stringify({ apiVersion: "v1", kind: "DeleteOptions", propagationPolicy: "Foreground",
      preconditions: { uid: metadata.uid } });
    try {
      await control([timeout, "delete", "--raw", uri, "-f", "-"], body);
      deleted++;
    } catch { /* A failed or superseded claim can be reconciled at the next startup. */ }
  }
  return { scanned: claims.items.length, terminal: stale.length - missing, missing, deleted };
}
