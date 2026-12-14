// Coordinates opt-in cluster-wide launch admission without changing existing workflows.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { Pool, type PoolClient } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { z } from "zod";

const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const secretKey = z.string().regex(/^TF4_ADMISSION_INVENTORY_[A-Z0-9_]+$/);
const database = z.url({ protocol: /^postgres(?:ql)?$/ });
const scopes = z.array(z.strictObject({ id: identifier, namespace: identifier, inventoryEnv: secretKey })).min(1).max(50);
const lock = "tf4:cluster-admission:launch";
export type Launch = { id: string; scope: string; project: string; workflow: "tf4.run" | "tf4.twin-generate"; input: object };
type Queued = Launch & { position: string; state: "queued" | "reserved" };
type Policy = { project_cap: number; agent_cap: number; scopes: string[]; held_scopes: string[] };
type Inventory = (scope: string) => Promise<number>;

/** Reads the configuration only when explicitly enabled. */
export function admissionEnvironment(env = process.env) {
  if (env.TF4_CLUSTER_ADMISSION !== "1") return;
  const entries = scopes.parse(JSON.parse(env.TF4_ADMISSION_SCOPES ?? "[]"));
  const scope = identifier.parse(env.TF4_ADMISSION_SCOPE);
  if (new Set(entries.map(entry => entry.id)).size !== entries.length || !entries.some(entry => entry.id === scope))
    throw new Error("Invalid cluster admission scope inventory.");
  return { scope, entries, url: database.parse(env.TF4_ADMISSION_DATABASE_URL) };
}

export class ClusterAdmission {
  constructor(private readonly pool: Pool, readonly scope: string,
    private readonly scopeIds: string[], private readonly inventory: Inventory,
    private readonly observedDispatch: (launch: Launch) => Promise<boolean>) {}

  async exclusively<T>(key: string, action: (client: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      const result = await action(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { db.release(); }
  }

  async policy(db: PoolClient) {
    const { rows: [policy] } = await db.query<Policy>("SELECT project_cap, agent_cap, scopes, held_scopes FROM public.tf4_admission_config WHERE singleton");
    if (!policy || [...policy.scopes].sort().join(",") !== [...this.scopeIds].sort().join(","))
      throw new Error("Cluster admission inventory does not match coordinator policy.");
    return policy;
  }

  async queue(item: Omit<Launch, "scope">) {
    await this.exclusively(lock, async db => {
      await this.policy(db);
      await db.query(`INSERT INTO public.tf4_admission_launch (scope, run_id, project, workflow, input)
        VALUES ($1, $2, $3, $4, $5)`, [this.scope, item.id, item.project, item.workflow, item.input]);
    });
  }

  async count(policy: Policy) {
    return (await Promise.all(policy.scopes.map(this.inventory))).reduce((total, count) => total + count, 0);
  }

  async dispatch(enqueue: (launch: Launch) => Promise<void>, canDispatch: (client: PoolClient) => Promise<boolean> = async () => true) {
    const reserved = await this.exclusively(lock, async db => {
      const policy = await this.policy(db);
      const { rows: [head] } = await db.query<Queued>(`SELECT scope, run_id AS id, project, workflow, input, position, state
        FROM public.tf4_admission_launch WHERE state IN ('queued', 'reserved') ORDER BY position LIMIT 1`);
      if (!head || head.scope !== this.scope || policy.held_scopes.includes(this.scope)) return;
      const count = await this.count(policy);
      if (head.state === "queued") {
        if (count >= policy.project_cap || !await canDispatch(db)) return;
        await db.query("UPDATE public.tf4_admission_launch SET state = 'reserved' WHERE position = $1", [head.position]);
      }
      return head;
    });
    if (!reserved) return;
    await this.exclusively(lock, async db => {
      const policy = await this.policy(db);
      if (policy.held_scopes.includes(this.scope)) return;
      const { rowCount } = await db.query("SELECT 1 FROM public.tf4_admission_launch WHERE position = $1 AND state = 'reserved'", [reserved.position]);
      if (!rowCount) return;
      const count = await this.count(policy);
      if (!await this.observedDispatch(reserved) && (count >= policy.project_cap || !await canDispatch(db))) return;
      await enqueue(reserved);
      if (!await this.observedDispatch(reserved)) throw new Error("Admitted workflow is not visible in its enrolled inventory.");
      await db.query("UPDATE public.tf4_admission_launch SET state = 'dispatched', input = '{}'::jsonb WHERE position = $1", [reserved.position]);
    });
  }

  async queued() {
    const { rows } = await this.pool.query<{ id: string; project: string; at: Date }>(`SELECT run_id AS id, project, queued_at AS at
      FROM public.tf4_admission_launch WHERE scope = $1 AND state IN ('queued', 'reserved') ORDER BY position LIMIT 150`, [this.scope]);
    return rows.map(row => ({ ...row, at: row.at.toISOString(), state: "queued" }));
  }

  async queuedInput(runId: string) {
    const { rows: [row] } = await this.pool.query<{ input: unknown }>(
      "SELECT input FROM public.tf4_admission_launch WHERE scope = $1 AND run_id = $2 AND state IN ('queued', 'reserved')",
      [this.scope, runId]);
    return row;
  }

  async waiting(runId: string) {
    const { rows: [item] } = await this.pool.query<{ position: number }>(`SELECT position FROM
      (SELECT run_id, scope, row_number() OVER (ORDER BY position)::integer AS position
       FROM public.tf4_admission_launch WHERE state IN ('queued', 'reserved')) AS line
       WHERE scope = $1 AND run_id = $2`, [this.scope, runId]);
    if (!item) return;
    const db = await this.pool.connect();
    try {
      const policy = await this.policy(db);
      const active = await this.count(policy);
      return { ...item, active, reason: policy.held_scopes.includes(this.scope) ? "rollout" :
        active >= policy.project_cap ? "capacity" : "worker" };
    } catch {
      return { ...item, active: null, reason: "inventory" };
    } finally { db.release(); }
  }
}

/** Opens bounded, read-only inventory connections only in admission mode. */
export function configuredAdmission(env = process.env) {
  const config = admissionEnvironment(env);
  if (!config) return;
  const poolOptions = databaseLimits({ max: 4, connectionTimeoutMillis: 4_000, statement_timeout: 8_000 }, env);
  const inventory = new Map(config.entries.flatMap(({ id, inventoryEnv }) => {
    const url = database.safeParse(env[inventoryEnv]);
    return url.success ? [[id, new Pool({ ...poolOptions, ...databaseConnection(url.data, env), options: "-c default_transaction_read_only=on" })] as const] : [];
  }));
  const pool = new Pool({ ...poolOptions, ...databaseConnection(config.url, env) });
  const allPools = [pool, ...inventory.values()];
  for (const connection of allPools) connection.on("error", () => {});
  const coordinator = new ClusterAdmission(pool, config.scope, config.entries.map(item => item.id), async scope => {
    const { rows: [row] } = await inventory.get(scope)?.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM dbos.workflow_status
       WHERE name IN ('tf4.run', 'tf4.twin-generate') AND status IN ('PENDING', 'ENQUEUED', 'DELAYED')`) ?? { rows: [] };
    if (!row) throw new Error("No cluster admission inventory result.");
    return row.count;
  }, async launch => {
    const result = await inventory.get(launch.scope)?.query(
      "SELECT 1 FROM dbos.workflow_status WHERE workflow_uuid = $1 AND name = $2", [launch.id, launch.workflow]);
    return result?.rowCount === 1;
  });
  return { coordinator, namespaces: [...new Set(config.entries.map(item => item.namespace))],
    close: async () => { await Promise.all(allPools.map(connection => connection.end())); } };
}
