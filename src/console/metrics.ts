// Implements metrics.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Pool } from "pg";
import { databaseConnection, databaseLimits } from "../../modules/database-connection.ts";
import { z } from "zod";
import { localAgentContext } from "../agents/crossplane.ts";
import { databaseUrlFromEnv, runtimeDatabaseMigrations } from "../esb/dbos.ts";

const exec = promisify(execFile);
const pods = z.object({ items: z.array(z.object({ metadata: z.object({
  name: z.string(), labels: z.record(z.string(), z.string()).optional(), deletionTimestamp: z.string().optional(),
}) })) });
const samples = z.object({ items: z.array(z.object({
  metadata: z.object({ name: z.string() }), timestamp: z.iso.datetime(),
  containers: z.array(z.object({ usage: z.object({ cpu: z.string(), memory: z.string() }) })),
})) });
const agents = z.object({ items: z.array(z.object({
  metadata: z.object({ name: z.string() }),
  spec: z.object({ runDir: z.string() }),
  status: z.object({ phase: z.string().optional(), succeeded: z.number().optional(), failed: z.number().optional() }).optional(),
})) });
/** Returns active Job Names. */
export function activeJobNames(rows: string) {
  return new Set(rows.split("\n").flatMap(row => {
    const [name, count, conditions] = row.split("\t");
    const terminal = conditions?.split(/\s+/).some(condition => condition === "Complete" || condition === "Failed");
    return name && Number(count) > 0 && !terminal ? [name] : [];
  }));
}
/** Returns running Agent Runs. */
export function runningAgentRuns(items: z.infer<typeof agents>["items"], activeJobs: Set<string>, runningJobs: Set<string>) {
  return items.filter(({ metadata, status }) => {
    const job = `${metadata.name}-job`;
    return activeJobs.has(job) && runningJobs.has(job) && !status?.succeeded && !status?.failed &&
      !["Succeeded", "Failed"].includes(status?.phase ?? "");
  });
}
const cpuUnits: Record<string, number> = { n: 1e-6, u: 1e-3, m: 1, "": 1e3 };
const memoryUnits: Record<string, number> = { Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, k: 1e3, M: 1e6, G: 1e9, "": 1 };

/** Returns quantity. */
export function quantity(value: string, units: "cpu" | "memory") {
  const match = /^(\d+(?:\.\d+)?)([a-zA-Z]*)$/.exec(value);
  if (!match) return;
  const scale = (units === "cpu" ? cpuUnits : memoryUnits)[match[2]!];
  const converted = Number(match[1]) * (scale ?? Number.NaN);
  if (Number.isFinite(converted) && converted <= Number.MAX_SAFE_INTEGER) return converted;
}

async function kubeText(args: string[]) {
  return (await exec("kubectl", ["--context", localAgentContext(), ...args], { timeout: 5000, maxBuffer: 4_000_000 })).stdout;
}

async function kube(args: string[]) {
  return JSON.parse(await kubeText(args)) as unknown;
}

const runningPods = () => kube(["get", "pods", "-n", "tf4", "--field-selector=status.phase=Running", "-o", "json"])
  .then(data => pods.parse(data));

/** Returns job Metrics. */
export function jobMetrics(databaseUrl = databaseUrlFromEnv(), observeKubernetes = true) {
  const pool = new Pool({ ...databaseConnection(databaseUrl), ...databaseLimits({ max: 2, connectionTimeoutMillis: 4000, statement_timeout: 4000 }) });
  pool.on("error", () => {});
  const ready = (runtimeDatabaseMigrations() ? pool.query(`CREATE TABLE IF NOT EXISTS tf4_console_job_samples (
    job text NOT NULL, pod text NOT NULL, sampled_at timestamptz NOT NULL,
    cpu_millicores double precision NOT NULL, memory_bytes bigint NOT NULL,
    PRIMARY KEY (job, pod, sampled_at)
  )`) : pool.query("SELECT 1 FROM public.tf4_console_job_samples LIMIT 0")).then(() => true, () => false);
  let active: Promise<void> | undefined;
  async function collect() {
    if (!await ready) return;
    const [list, usage] = await Promise.all([
      runningPods(),
      kube(["get", "--raw", "/apis/metrics.k8s.io/v1beta1/namespaces/tf4/pods"]).then(data => samples.parse(data)),
    ]);
    const jobs = new Map(list.items.map(({ metadata }) => [metadata.name, metadata.labels?.["batch.kubernetes.io/job-name"]]));
    await Promise.all(usage.items.map(async ({ metadata, timestamp, containers }) => {
      const job = jobs.get(metadata.name);
      if (!job?.startsWith("tf4-") || !containers.length) return;
      const cpu = containers.map(({ usage }) => quantity(usage.cpu, "cpu"));
      const memory = containers.map(({ usage }) => quantity(usage.memory, "memory"));
      if (cpu.some(value => value === undefined) || memory.some(value => value === undefined)) return;
      const total = (values: (number | undefined)[]) => values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      await pool.query(`INSERT INTO tf4_console_job_samples VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [job, metadata.name, timestamp, total(cpu), Math.round(total(memory))]);
    }));
  }
  const tick = () => { active ??= collect().catch(() => {}).finally(() => { active = undefined; }); };
  const timer = observeKubernetes ? setInterval(tick, 15_000).unref() : undefined;
  if (observeKubernetes) tick();
  let live: { at: number; value: ReturnType<typeof observe> } | undefined;
  async function observe() {
    const [workers, batch, running] = await Promise.all([
      kube(["get", "agentruns.tf4.transforge.io", "-n", "tf4", "-o", "json"]).then(data => agents.parse(data)).catch(() => undefined),
      kubeText(["get", "jobs", "-n", "tf4", "-o",
        'jsonpath={range .items[*]}{.metadata.name}{"\\t"}{.status.active}{"\\t"}{.status.conditions[?(@.status=="True")].type}{"\\n"}{end}'])
        .then(activeJobNames).catch(() => undefined),
      runningPods().then(list => new Set(list.items.flatMap(({ metadata }) => {
        const job = metadata.labels?.["batch.kubernetes.io/job-name"];
        return job && !metadata.deletionTimestamp ? [job] : [];
      }))).catch(() => undefined),
    ]);
    return {
      workers: batch && running && workers ? runningAgentRuns(workers.items, batch, running) : undefined,
      jobsActive: batch?.size ?? null,
    };
  }
  return {
    async counts(id: string) {
      if (!observeKubernetes) return { workersActive: null, runWorkersActive: null, jobsActive: null };
      if (!live || Date.now() - live.at >= 15_000) live = { at: Date.now(), value: observe() };
      const { workers, jobsActive } = await live.value;
      return { workersActive: workers?.length ?? null, runWorkersActive: workers?.filter(item => item.spec.runDir.split("/")[0] === id).length ?? null, jobsActive };
    },
    async latest(jobNames: string[]) {
      if (!jobNames.length || !await ready) return null;
      const result = await pool.query<{ at: Date; cpu: number; memory: number; jobs: number }>(`
        SELECT sampled_at AS at, sum(cpu_millicores) AS cpu, sum(memory_bytes)::double precision AS memory,
          count(DISTINCT job)::integer AS jobs
        FROM tf4_console_job_samples WHERE job = ANY($1::text[])
        GROUP BY sampled_at ORDER BY sampled_at DESC LIMIT 1`, [jobNames]);
      return result.rows[0] ?? null;
    },
    async read(jobs: string[]) {
      if (!jobs.length || !await ready) return [];
      const result = await pool.query<{ job: string; at: Date; cpu: number; memory: number }>(`
        SELECT job, sampled_at AS at, sum(cpu_millicores) AS cpu, sum(memory_bytes)::double precision AS memory
        FROM tf4_console_job_samples WHERE job = ANY($1::text[])
        GROUP BY job, sampled_at ORDER BY sampled_at DESC LIMIT 600`, [jobs]);
      return result.rows;
    },
    async close() { clearInterval(timer); await active; await pool.end(); },
  };
}
