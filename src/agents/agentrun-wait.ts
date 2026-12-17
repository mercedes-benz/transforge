// Implements the AgentRun status wait: wakes on the completion hint, otherwise polls.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { sharedBus } from "../esb/bus/index.ts";
import { reconcileMs, waitForEvent } from "../esb/bus/wake.ts";

const legacyPollMs = 2_000;

/** Resolves when this AgentRun reports done or after the poll interval; callers always re-read the cluster. */
export async function awaitAgentRunChange(agentRun: { name: string; namespace: string }, pollMs?: number) {
  const bus = await sharedBus();
  await waitForEvent(bus, "slice.done", event => event.data.agentRun.name === agentRun.name &&
    event.data.agentRun.namespace === agentRun.namespace, pollMs ?? (bus ? reconcileMs() : legacyPollMs));
}

/** Resolves on any finished AgentRun, which frees admission capacity, or after the retry interval. */
export async function awaitAgentRunCapacity(retryMs = legacyPollMs) {
  const bus = await sharedBus();
  await waitForEvent(bus, "slice.done", () => true, bus ? reconcileMs() : retryMs);
}
