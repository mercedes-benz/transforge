// Implements index.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Durable orchestration contract. DBOS is the only implementation today; the engine depends only on this. */
export interface Approval { by: string; reason: string; at: string }
/** Describes workflow Status View. */
export interface WorkflowStatusView { id: string; status: string }
/** Describes esb. */
export interface Esb {
  /** Register a workflow body under a stable name (must happen before launch, in every process). */
  register<A, R>(name: string, body: (args: A) => Promise<R>): (args: A) => Promise<R>;
  launch(): Promise<void>;
  /** Start a registered workflow with a caller-chosen id and return its result promise. */
  start<A, R>(body: (args: A) => Promise<R>, id: string, args: A, queueName?: string): Promise<{ id: string; result(): Promise<R> }>;
  /** Journaled step: runs once; on recovery the recorded result is replayed. */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  workflowId?(): string | undefined;
  setEvent?<T>(key: string, value: T): Promise<void>;
  /** Wait for an owner message on a gate topic; null on timeout. */
  waitForApproval(gate: string, timeoutSeconds: number): Promise<Approval | null>;
  receive<T>(topic: string, timeoutSeconds: number): Promise<T | null>;
  /** Result of an already-started (possibly recovered) workflow. */
  result<R>(id: string): Promise<R>;
  status(id: string): Promise<WorkflowStatusView | undefined>;
  shutdown(): Promise<void>;
}
/** Defines approval Topic. */
export const approvalTopic = (gate: string) => `approval:${gate}`;
