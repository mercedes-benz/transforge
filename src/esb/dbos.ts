// Implements dbos.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { DBOS, DBOSClient } from "@dbos-inc/dbos-sdk";
import { Pool } from "pg";
import { azurePostgres, databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { approvalTopic, type Approval, type Esb } from "./index.ts";

export function databaseUrlFromEnv(env = process.env) {
  const url = env.TF4_DATABASE_URL?.trim();
  if (!url) throw new Error("TF4_DATABASE_URL is required to connect to the TF4 database.");
  return url;
}
/** Defines runtime Database Migrations. */
export const runtimeDatabaseMigrations = (env = process.env) => env.TF4_RUNTIME_DB_MIGRATIONS !== "0";

const registered = new Map<string, unknown>();

function configuredPool(databaseUrl: string) {
  if (!azurePostgres(databaseUrl) && !process.env.TF4_EXECUTION_POLICY) return;
  const pool = new Pool({ ...databaseConnection(databaseUrl), ...databaseLimits(),
    idle_in_transaction_session_timeout: 60_000 });
  pool.on("error", () => {});
  return pool;
}

/** Implements the dbos Esb. */
export class DbosEsb implements Esb {
  private readonly pool?: Pool;
  constructor(private readonly databaseUrl = databaseUrlFromEnv(), private readonly applicationName = "tf4") {
    this.pool = configuredPool(databaseUrl);
    DBOS.setConfig({ name: applicationName, systemDatabaseUrl: databaseUrl, logLevel: "warn",
      ...(this.pool && { systemDatabasePool: this.pool }),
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
  setEvent<T>(key: string, value: T) { return DBOS.setEvent(key, value); }
  async waitForApproval(gate: string, timeoutSeconds: number) { return DBOS.recv<Approval>(approvalTopic(gate), timeoutSeconds); }
  receive<T>(topic: string, timeoutSeconds: number) { return DBOS.recv<T>(topic, timeoutSeconds); }
  result<R>(id: string) { return DBOS.retrieveWorkflow<R>(id).getResult(); }
  async status(id: string) {
    const status = await DBOS.getWorkflowStatus(id);
    return status ? { id, status: status.status } : undefined;
  }
  async shutdown() {
    try { await DBOS.shutdown(); } finally { await this.pool?.end(); }
  }
}

/** Out-of-process access for the CLI: send approvals and read status without registering workflows. */
export async function withClient<T>(action: (client: DBOSClient) => Promise<T>, databaseUrl = databaseUrlFromEnv()) {
  const pool = configuredPool(databaseUrl);
  try {
    const client = await DBOSClient.create({ systemDatabaseUrl: databaseUrl, ...(pool && { systemDatabasePool: pool }) });
    try { return await action(client); } finally { await client.destroy(); }
  } finally { await pool?.end(); }
}
/** Send Approval. */
export const sendApproval = (runId: string, gate: string, approval: Approval) =>
  withClient(client => client.send(runId, approval, approvalTopic(gate)));
