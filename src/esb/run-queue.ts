// Implements run queue.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { withClient } from "./dbos.ts";

/** Run Queue. */
export const runQueue = "tf4-runs";

/** Run Queue Depth. */
export function runQueueDepth() {
  return withClient(async client => (await client.listWorkflows({
    queueName: runQueue, status: "ENQUEUED", loadInput: false, loadOutput: false,
  })).length);
}
