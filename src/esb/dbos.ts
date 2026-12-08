// Implements dbos.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { DBOS, DBOSClient } from "@dbos-inc/dbos-sdk";
import { approvalTopic, type Approval, type Esb } from "./index.ts";

/** Defines default Database Url. */
export const defaultDatabaseUrl = process.env.TF4_DATABASE_URL ?? "postgresql://tf4:tf4-local-dev@127.0.0.1:54329/tf4";
/** Defines runtime Database Migrations. */
export const runtimeDatabaseMigrations = (env = process.env) => env.TF4_RUNTIME_DB_MIGRATIONS !== "0";

const registered = new Map<string, unknown>();

/** Implements the dbos Esb. */
export class DbosEsb implements Esb {
  constructor(private readonly databaseUrl = defaultDatabaseUrl, private readonly applicationName = "tf4") {
    DBOS.setConfig({ name: applicationName, systemDatabaseUrl: databaseUrl, logLevel: "warn",
      ...(process.env.TF4_WORKER_VERSION && { applicationVersion: process.env.TF4_WORKER_VERSION }),
      ...(process.env.TF4_WORKER_EXECUTOR && { executorID: process.env.TF4_WORKER_EXECUTOR }),
      runMigrations: runtimeDatabaseMigrations() });
  }
  /** Registration is process-global in DBOS; a name registers once and later calls reuse it. */
  register<A, R>(name: string, body: (args: A) => Promise<R>) {
    const existing = registered.get(name);
    if (existing) return existing as (args: A) => Promise<R>;
    const workflow = DBOS.registerWorkflow(body, { name });
    registered.set(name, workflow);
    return workflow;
  }
  async launch() { await DBOS.launch(); }
  async registerQueue(name: string) { await DBOS.registerQueue(name); }
  applicationVersion() { return DBOS.applicationVersion; }
  async start<A, R>(body: (args: A) => Promise<R>, id: string, args: A, queueName?: string) {
    const handle = await DBOS.startWorkflow(body, { workflowID: id, queueName })(args);
    return { id, result: () => handle.getResult() };
  }
  step<T>(name: string, fn: () => Promise<T>) { return DBOS.runStep(fn, { name }); }
  workflowId() { return DBOS.workflowID; }
  async waitForApproval(gate: string, timeoutSeconds: number) { return DBOS.recv<Approval>(approvalTopic(gate), timeoutSeconds); }
  receive<T>(topic: string, timeoutSeconds: number) { return DBOS.recv<T>(topic, timeoutSeconds); }
  result<R>(id: string) { return DBOS.retrieveWorkflow<R>(id).getResult(); }
  async status(id: string) {
    const status = await DBOS.getWorkflowStatus(id);
    return status ? { id, status: status.status } : undefined;
  }
  async shutdown() { await DBOS.shutdown(); }
}

/** Out-of-process access for the CLI: send approvals and read status without registering workflows. */
export async function withClient<T>(action: (client: DBOSClient) => Promise<T>, databaseUrl = defaultDatabaseUrl) {
  const client = await DBOSClient.create({ systemDatabaseUrl: databaseUrl });
  try { return await action(client); } finally { await client.destroy(); }
}
/** Send Approval. */
export const sendApproval = (runId: string, gate: string, approval: Approval) =>
  withClient(client => client.send(runId, approval, approvalTopic(gate)));
