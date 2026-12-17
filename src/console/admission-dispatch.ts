// Relays durable admission records into the local worker's versioned DBOS queue.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import type { PoolClient } from "pg";
import { withClient } from "../esb/dbos.ts";
import type { ClusterAdmission, Launch } from "../esb/cluster-admission.ts";
import { runQueue } from "../esb/run-queue.ts";

async function enqueueLaunch(launch: Launch, version: string) {
  await withClient(async client => {
    const [existing] = await client.listWorkflows({ workflowIDs: [launch.id], loadInput: false, loadOutput: false });
    if (existing) {
      if (existing.workflowName !== launch.workflow) throw new Error("Admission workflow identity changed.");
      return;
    }
    await client.enqueue({ workflowName: launch.workflow, workflowID: launch.id, queueName: runQueue, appVersion: version },
      { ...launch.input, workerPreflight: true, clusterAdmitted: true });
  });
}

export function relayAdmission(coordinator: ClusterAdmission, version: string, canDispatch: (client: PoolClient) => Promise<boolean>) {
  let current: Promise<void> | undefined;
  const tick = () => {
    if (current) return;
    current = coordinator.dispatch(launch => enqueueLaunch(launch, version), canDispatch)
      .catch(() => {}).finally(() => { current = undefined; });
  };
  const timer = setInterval(tick, 2_000).unref();
  tick();
  return async () => { clearInterval(timer); await current; };
}
