// Executes isolated, non-agent twin gates in Kubernetes Jobs.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { mavenMirrorSettings } from "../../images/shared/enterprise-build.mjs";
import { kubectl } from "../agents/crossplane.ts";

const label = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const image = z.string().regex(/^[a-z0-9][a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/);
const registry = z.url({ protocol: /^https?$/ }).max(512)
  .regex(/^https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._~%/-]*)?$/);
const settings = z.object({
  namespace: label, claim: label, image, nodeLabel: z.string().regex(/^[a-z0-9./_-]+$/),
  pool: label, taint: label, pullSecret: label, workload: label,
  npmRegistry: registry.optional(), mavenMirror: registry.optional(),
});
type Settings = z.infer<typeof settings>;
const jobStatus = z.object({ status: z.object({
  conditions: z.array(z.object({ type: z.string(), status: z.string() })).optional(),
}).optional() });
const pods = z.object({ items: z.array(z.object({ status: z.object({
  podIP: z.ipv4().optional(),
  conditions: z.array(z.object({ type: z.string(), status: z.string() })).optional(),
}).optional() })) });
const envName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);
type SecretRefs = Record<string, { name: string; key: string }>;
const mountedConfig = z.strictObject({ name: z.string().min(1).max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
  key: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/) });
export const gateConfigDirectory = "/etc/tf4/gate-config";
type Gate = {
  id: string; workspace: string; directory?: string; command: readonly string[];
  image?: string; mountWorkspace?: boolean;
  timeoutSeconds?: number; env?: Record<string, string>; secretRefs?: SecretRefs; readOnly?: boolean;
  port?: number; healthPath?: string; tcp?: boolean; configFile?: z.input<typeof mountedConfig>;
};
type Control = (args: string[], input?: string) => Promise<string>;

/** Namespaced, bounded Job transport for trusted gate implementations. */
export class TwinJobs {
  private readonly config: Settings;
  constructor(private readonly runDir: string, config: Settings, private readonly control: Control = kubectl,
    private readonly pause = (ms: number) => setTimeout(ms)) {
    this.config = settings.parse(config);
  }

  /** Runs a compile or package gate on POSIX scratch with configured dependency sources. */
  build(gate: Omit<Gate, "command" | "env"> & { directory: string }, tool: "maven" | "npm", script: string) {
    const { npmRegistry, mavenMirror } = this.config;
    const env: Record<string, string> = {};
    if (tool === "npm" && npmRegistry) env.NPM_CONFIG_REGISTRY = npmRegistry;
    if (tool === "maven" && mavenMirror) {
      env.TF4_TWIN_MAVEN_SETTINGS = mavenMirrorSettings(mavenMirror);
      script = `printf '%s' "$TF4_TWIN_MAVEN_SETTINGS" > /tmp/tf4-maven-settings.xml &&
        mvn() { command mvn -s /tmp/tf4-maven-settings.xml "$@"; } && ${script}`;
    }
    return this.run({ ...gate, env, command: ["/bin/sh", "-ec",
      `cp -R /workspace /tmp/build && cd "/tmp/build/$1" && ${script}`, "build", gate.directory] });
  }

  private async start(gate: Gate) {
    const { namespace, claim, nodeLabel, pool, taint, pullSecret, workload } = this.config;
    const gateImage = image.parse(gate.image ?? this.config.image);
    label.parse(gate.id);
    const workspace = await realpath(gate.workspace);
    const runDir = await realpath(this.runDir);
    const subPath = path.relative(path.dirname(runDir), workspace);
    if (workspace !== gate.workspace || !workspace.startsWith(runDir + path.sep) ||
        !/^[a-z0-9][a-z0-9_-]*(?:\/[a-zA-Z0-9._-]+)+$/.test(subPath))
      throw new Error("Twin Job workspace must be a regular directory within its run.");
    const work = gate.directory ? await realpath(path.join(workspace, gate.directory)) : workspace;
    if (work !== workspace && !work.startsWith(workspace + path.sep))
      throw new Error("Twin Job work directory escaped its workspace.");
    const workingDir = path.posix.join("/workspace", path.relative(workspace, work));
    const name = `tf4-twin-${randomBytes(12).toString("hex")}`;
    const activeDeadlineSeconds = z.number().int().min(1).max(3600).parse(gate.timeoutSeconds ?? 600);
    const port = gate.port === undefined ? undefined : z.number().int().min(1024).max(65535).parse(gate.port);
    const health = z.string().regex(/^\/[a-zA-Z0-9/_-]*$/).parse(gate.healthPath ?? "/");
    const command = z.array(z.string().min(1).max(4000)).min(1).max(30).parse(gate.command);
    const env = Object.entries(gate.env ?? {}).map(([name, value]) => ({ name: envName.parse(name), value }));
    const refs = Object.entries(gate.secretRefs ?? {}).map(([name, ref]) => ({ name: envName.parse(name),
      valueFrom: { secretKeyRef: { name: label.parse(ref.name), key: z.string().regex(/^[A-Za-z0-9._-]+$/).parse(ref.key) } } }));
    const mount = gate.mountWorkspace !== false;
    const config = gate.configFile && mountedConfig.parse(gate.configFile);
    const manifest = { apiVersion: "batch/v1", kind: "Job", metadata: { name, namespace },
      spec: { activeDeadlineSeconds, backoffLimit: 0, ttlSecondsAfterFinished: 300,
        template: { metadata: { labels: { "tf4.transforge.io/twin-gate": workload } }, spec: {
          serviceAccountName: workload, automountServiceAccountToken: false, enableServiceLinks: false, restartPolicy: "Never",
          imagePullSecrets: [{ name: pullSecret }],
          nodeSelector: { [nodeLabel]: pool },
          tolerations: [{ key: "workload", operator: "Equal", value: taint, effect: "NoSchedule" }],
          securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: "RuntimeDefault" } },
          containers: [{ name: "gate", image: gateImage, command, workingDir: mount ? workingDir : "/tmp",
            env: [{ name: "HOME", value: "/tmp" }, ...env, ...refs],
            securityContext: { readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
            resources: { requests: { cpu: "500m", memory: "1Gi" }, limits: { cpu: "2", memory: "4Gi" } },
            volumeMounts: [...(mount ? [{ name: "workspace", mountPath: "/workspace", subPath, readOnly: gate.readOnly === true }] : []),
              ...(config ? [{ name: "gate-config", mountPath: gateConfigDirectory, readOnly: true }] : []),
              { name: "tmp", mountPath: "/tmp" }],
            ...(port && { ports: [{ containerPort: port }],
              readinessProbe: { ...(gate.tcp ? { tcpSocket: { port } } : { httpGet: { path: health, port } }), periodSeconds: 2 } }),
          }],
          volumes: [...(mount ? [{ name: "workspace", persistentVolumeClaim: { claimName: claim } }] : []),
            ...(config ? [{ name: "gate-config", configMap: { name: config.name, items: [{ key: config.key, path: config.key }] } }] : []),
            { name: "tmp", emptyDir: { sizeLimit: "8Gi" } }],
        } },
      },
    };
    await this.control(["-n", namespace, "create", "-f", "-", "--request-timeout=10s"], JSON.stringify(manifest));
    return { name, port, activeDeadlineSeconds, health };
  }

  private command(...args: string[]) {
    return this.control(["-n", this.config.namespace, ...args, "--request-timeout=10s"]);
  }

  private async condition(name: string) {
    const state = jobStatus.parse(JSON.parse(await this.command("get", "job", name, "-o", "json")));
    return state.status?.conditions?.find(item => ["Complete", "Failed"].includes(item.type) && item.status === "True")?.type;
  }

  private async remove(name: string) {
    await this.command("delete", "job", name, "--ignore-not-found", "--wait=false");
  }

  /** Returns only the terminal verdict, not container logs. */
  async run(gate: Gate) {
    const job = await this.start(gate);
    const deadline = Date.now() + (job.activeDeadlineSeconds + 30) * 1000;
    try {
      while (Date.now() < deadline) {
        const condition = await this.condition(job.name);
        if (condition) return condition === "Complete";
        await this.pause(2000);
      }
      return false;
    } finally { await this.remove(job.name); }
  }

  /** Exposes the healthy staging Pod to the callback only for the lifetime of its Job. */
  async withService<T>(gate: Gate & { port: number }, use: (origin: URL) => Promise<T>) {
    const job = await this.start(gate);
    const deadline = Date.now() + 120_000;
    try {
      while (Date.now() < deadline && !(await this.condition(job.name))) {
        const { items } = pods.parse(JSON.parse(await this.command("get", "pods", "-l", `batch.kubernetes.io/job-name=${job.name}`, "-o", "json")));
        const status = items[0]?.status;
        const ip = status?.podIP;
        if (ip && status.conditions?.some(c => c.type === "Ready" && c.status === "True")) {
          const origin = new URL(`http://${ip}:${job.port}`);
          const ready = gate.tcp || await fetch(new URL(job.health, origin), { redirect: "error", signal: AbortSignal.timeout(1000) })
            .then(response => response.ok, () => false);
          if (ready) return await use(origin);
        }
        await this.pause(2000);
      }
      throw new Error("Twin staging Job did not become ready.");
    } finally { await this.remove(job.name); }
  }
}

/** Selects the Kubernetes transport only for an explicitly configured isolated worker. */
export function twinJobs(runDir: string, env = process.env) {
  if (env.TF4_TWIN_GATE_EXECUTOR !== "kubernetes") return;
  if (env.TF4_AGENT_WORKSPACE !== "ephemeral") throw new Error("Twin Kubernetes gates require an in-cluster worker.");
  const config = settings.parse({ namespace: env.TF4_AGENT_NAMESPACE, claim: env.TF4_TWIN_RUNS_CLAIM,
    image: env.TF4_TWIN_GATE_IMAGE, nodeLabel: env.TF4_TWIN_GATE_NODE_LABEL, pool: env.TF4_TWIN_GATE_POOL,
    taint: env.TF4_TWIN_GATE_TAINT, pullSecret: env.TF4_TWIN_PULL_SECRET, workload: env.TF4_TWIN_WORKLOAD_SA,
    npmRegistry: env.TF4_TWIN_NPM_REGISTRY, mavenMirror: env.TF4_TWIN_MAVEN_MIRROR });
  return new TwinJobs(runDir, config);
}
