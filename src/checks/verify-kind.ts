// Implements verify kind.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { aksVerifier, verifyRegistrySignature } from "./verify-registry.ts";

const run = promisify(execFile);
const context = "kind-tf4-verify";
const provider = "tf4-verifier-kubernetes";
const workerBinding = "tf4-verifier-worker";
const runLabel = "tf4.transforge.io/verify";
/** Defines verifier Signing Job. */
export const verifierSigningJob = "runtime-signing";
/** Defines verifier Signing Secret. */
export const verifierSigningSecret = "runtime-signing-keys";
/** Defines verifier Signing Mount. */
export const verifierSigningMount = "/var/run/tf4-signing";
/** Defines replay Deadline Seconds. */
export const replayDeadlineSeconds = 7200;
/** Defines pinned Image. */
export const pinnedImage = z.string().max(256).regex(/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/)
  .refine(value => !value.includes(":latest@"));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const label = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const snapshotNamespace = z.string().regex(/^tf4-snapshot-[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/);
const snapshotLabel = z.string().regex(/^snapshot-[a-f0-9]{16}$/);
/** Defines snapshot Mount. */
export const snapshotMount = "/var/run/tf4-snapshot";
const podList = z.object({ items: z.array(z.object({ metadata: z.object({ name: z.string() }) })).max(1) });
/** Defines restricted Container. */
export const restrictedContainer = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } };
/** Defines restricted Pod. */
export const restrictedPod = {
  automountServiceAccountToken: false, enableServiceLinks: false,
  securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001,
    seccompProfile: { type: "RuntimeDefault" } },
};

/** Verify Kubectl. */
export function verifyKubectl(config = process.env.TF4_VERIFY_KUBECONFIG ?? path.join(homedir(), ".kube", "tf4-verify"),
  selectedContext = context, timeout = 240_000) {
  return async (args: string[], input?: string | Buffer, maxBuffer = 2_000_000) => {
    const command = run("kubectl", ["--kubeconfig", config, "--context", selectedContext, ...args],
      { encoding: "buffer", maxBuffer, timeout });
    if (input !== undefined) {
      command.child.stdin?.on("error", () => {});
      command.child.stdin?.end(input);
    }
    return (await command).stdout;
  };
}

type Kube = ReturnType<typeof verifyKubectl>;
const resource = (apiVersion: string, kind: string, name: string, spec: object) => ({ apiVersion, kind, metadata: { name }, spec });
type JobOptions = {
  port?: number;
  probes?: { readiness: string; liveness: string };
  secrets?: Record<string, { name: string; key: string }>;
  tmp?: boolean;
  postgresSocket?: boolean;
  postgresUid?: number;
  validateManifest?: boolean;
  deadlineSeconds?: number;
  cacheVolume?: { share: string; secret: string };
};
/** Implements the verify Namespace. */
export class VerifyNamespace {
  readonly namespace: string;
  constructor(private readonly kubectl: Kube = verifyKubectl(), corporateNamespace?: string, private readonly aksHost?: string,
    verifierId = randomUUID().replaceAll("-", "").slice(0, 16)) {
    this.namespace = corporateNamespace ? snapshotNamespace.parse(corporateNamespace) :
      `tf4-verify-${z.string().regex(/^[a-f0-9]{16}$/).parse(verifierId)}`;
  }

  static candidate(target: ReturnType<typeof aksVerifier>, verifierId?: string) {
    return target ? new VerifyNamespace(verifyKubectl(target.kubeconfig, target.context, 720_000), undefined, target.host, verifierId) :
      new VerifyNamespace();
  }

  command(args: string[], stdin?: string | Buffer, maxBuffer?: number) {
    return this.kubectl(["-n", this.namespace, ...args], stdin, maxBuffer);
  }

  async create() {
    await this.kubectl(["create", "-f", "-"], JSON.stringify({
      apiVersion: "v1", kind: "Namespace", metadata: { name: this.namespace,
        labels: { "pod-security.kubernetes.io/enforce": "restricted", ...(this.aksHost && { "tf4-verify": "true" }) } },
    }));
    if (this.aksHost) {
      await this.waitForAksBinding();
    }
    const deny = resource("networking.k8s.io/v1", "NetworkPolicy", "default-deny",
      { podSelector: {}, policyTypes: ["Ingress", "Egress"], ingress: [], egress: [] });
    const items = this.aksHost ? [deny] : [deny,
      resource("kubernetes.m.crossplane.io/v1alpha1", "ProviderConfig", provider, { credentials: { source: "InjectedIdentity" } }),
      { apiVersion: "rbac.authorization.k8s.io/v1", kind: "Role", metadata: { name: provider }, rules: [
        { apiGroups: ["batch"], resources: ["jobs"], verbs: ["get", "list", "watch", "create", "update", "patch", "delete"] },
      ] },
      { apiVersion: "rbac.authorization.k8s.io/v1", kind: "RoleBinding", metadata: { name: provider },
        roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name: provider },
        subjects: [{ kind: "ServiceAccount", name: provider, namespace: "crossplane-system" }] },
    ];
    await this.command(["create", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "List", items }));
  }

  private async waitForAksBinding() {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await this.command(["--request-timeout=2s", "get", "rolebinding", workerBinding]).then(() => true, () => false)) return;
      if (attempt < 19) await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error("Kyverno did not provision the namespace-local verifier role.");
  }

  async allowEgressToMirror(name: string, mirror: URL) {
    label.parse(name);
    if (mirror.protocol !== "http:" || !/^(?:10\.245|172\.(?:1[6-9]|2[0-9]|3[01]))\.\d{1,3}\.\d{1,3}$/.test(mirror.hostname) || !mirror.port ||
        mirror.username || mirror.password || mirror.search || mirror.hash) throw new Error("Expected an IPv4 endpoint for the trusted Maven mirror.");
    await this.command(["create", "-f", "-"], JSON.stringify(resource("networking.k8s.io/v1", "NetworkPolicy", `${name}-mirror`,
      { podSelector: { matchLabels: { [runLabel]: name } }, policyTypes: ["Egress"],
        egress: [{ to: [{ ipBlock: { cidr: `${mirror.hostname}/32` } }], ports: [{ protocol: "TCP", port: Number(mirror.port) }] }] })));
  }

  async allowJobConnection(from: string, to: string, port: number) {
    const selector = (name: string) => ({ matchLabels: { [runLabel]: label.parse(name) } });
    const ports = [{ protocol: "TCP", port }];
    for (const [name, peer, kind] of [[from, to, "Egress"], [to, from, "Ingress"]] as const) {
      await this.command(["create", "-f", "-"], JSON.stringify(resource("networking.k8s.io/v1", "NetworkPolicy", `${from}-to-${to}-${kind.toLowerCase()}`, {
        podSelector: selector(name), policyTypes: [kind], [kind.toLowerCase()]: [{ ports,
          [kind === "Egress" ? "to" : "from"]: [{ podSelector: selector(peer) }] }],
      })));
    }
  }

  async job(name: string, image: string, script: string, env: Record<string, string> = {}, options: JobOptions = {}) {
    if (name.startsWith("snapshot-") || snapshotNamespace.safeParse(this.namespace).success)
      throw new Error("Snapshot namespaces and jobs are reserved for snapshot verification.");
    if (name === verifierSigningJob || Object.values(options.secrets ?? {}).some(ref => ref.name === verifierSigningSecret))
      throw new Error("Signing keys are reserved for the runtime signing job.");
    return this.startJob(name, image, script, env, options);
  }

  async signingJob(image: string, deadlineSeconds = 300) {
    if (snapshotNamespace.safeParse(this.namespace).success) throw new Error("Snapshot namespaces are reserved.");
    return this.startJob(verifierSigningJob, image, "exec sleep infinity", {}, { deadlineSeconds }, true);
  }

  async snapshotJob(name: string, image: string, connectionSecret: string, endpoint: string, port: number, deadlineSeconds = 300) {
    snapshotLabel.parse(name);
    if (!snapshotNamespace.safeParse(this.namespace).success || connectionSecret === verifierSigningSecret)
      throw new Error("A dedicated snapshot namespace is required.");
    const secret = label.parse(connectionSecret);
    const ip = z.ipv4().parse(endpoint);
    const pgPort = z.number().int().min(1).max(65535).parse(port);
    await this.command(["create", "-f", "-"], JSON.stringify(resource("networking.k8s.io/v1", "NetworkPolicy", name, {
      podSelector: { matchLabels: { [runLabel]: name } }, policyTypes: ["Egress"],
      egress: [{ to: [{ ipBlock: { cidr: `${ip}/32` } }], ports: [{ protocol: "TCP", port: pgPort }] }],
    })));
    return this.startJob(name, image, "exec sleep infinity", { PGHOSTADDR: ip, PGPORT: String(pgPort) }, { deadlineSeconds }, false, secret);
  }

  async closeSnapshot(name: string) {
    snapshotLabel.parse(name);
    try {
      await this.command(["delete", "objects.kubernetes.m.crossplane.io", name,
        "--ignore-not-found", "--wait=true", "--timeout=60s"]);
    } finally {
      await this.command(["delete", "networkpolicy", name, "--ignore-not-found"]);
    }
  }

  private async startJob(name: string, image: string, script: string, env: Record<string, string>, options: JobOptions,
    signing = false, snapshot?: string) {
    label.parse(name);
    pinnedImage.parse(image);
    if (this.aksHost) await verifyRegistrySignature(this.aksHost, image);
    const activeDeadlineSeconds = z.number().int().min(1).max(replayDeadlineSeconds).parse(options.deadlineSeconds ?? (this.aksHost ? 900 : 300));
    const manifest = {
      ...resource("batch/v1", "Job", name, { backoffLimit: 0, activeDeadlineSeconds,
        template: {
          metadata: { labels: { [runLabel]: name } },
          spec: { ...restrictedPod, ...(options.postgresUid && { securityContext: {
              ...restrictedPod.securityContext, runAsUser: options.postgresUid, runAsGroup: options.postgresUid, fsGroup: options.postgresUid,
            } }), restartPolicy: "Never", ...(signing || snapshot || Boolean(this.aksHost) ? { terminationGracePeriodSeconds: 1 } : {}),
            ...(this.aksHost && { nodeSelector: { "kubernetes.azure.com/agentpool": "agents" },
              tolerations: [{ key: "workload", operator: "Equal", value: "tf4-agents", effect: "NoSchedule" }] }),
            volumes: [{ name: "work", emptyDir: { sizeLimit: "1Gi" } },
            ...(signing ? [{ name: "signing", secret: { secretName: verifierSigningSecret, defaultMode: 0o440 } }] : []),
            ...(snapshot ? [{ name: "snapshot", secret: { secretName: snapshot, defaultMode: 0o440,
              items: ["host", "database", "username", "password", "ca.crt"].map(key => ({ key, path: key })) } }] : []),
            ...(options.cacheVolume ? [{ name: "build-cache", csi: { driver: "file.csi.azure.com", readOnly: true,
              volumeAttributes: { shareName: options.cacheVolume.share, secretName: options.cacheVolume.secret } } }] : []),
            ...(options.tmp ? [{ name: "tmp", emptyDir: { sizeLimit: "256Mi" } }] : []),
            ...(options.postgresSocket ? [{ name: "postgres-socket", emptyDir: { sizeLimit: "1Mi" } }] : [])],
            containers: [{ name: "verify", image, imagePullPolicy: "IfNotPresent", command: ["/bin/sh", "-c", script],
              env: [...Object.entries({ HOME: "/work", TMPDIR: "/work", ...env }).map(([name, value]) => ({ name, value })),
                ...Object.entries(options.secrets ?? {}).map(([name, secretKeyRef]) => ({ name, valueFrom: { secretKeyRef } }))],
              ...(options.port ? { ports: [{ containerPort: options.port }] } : {}),
              ...(options.probes ? {
                readinessProbe: { httpGet: { port: options.port, path: options.probes.readiness }, periodSeconds: 2 },
                livenessProbe: { httpGet: { port: options.port, path: options.probes.liveness }, periodSeconds: 2 },
                startupProbe: { httpGet: { port: options.port, path: options.probes.liveness }, periodSeconds: 2, failureThreshold: 40 },
              } : {}),
              securityContext: restrictedContainer, volumeMounts: [{ name: "work", mountPath: "/work" },
                ...(signing ? [{ name: "signing", mountPath: verifierSigningMount, readOnly: true }] : []),
                ...(snapshot ? [{ name: "snapshot", mountPath: snapshotMount, readOnly: true }] : []),
                ...(options.cacheVolume ? [{ name: "build-cache", mountPath: "/cache", readOnly: true }] : []),
                ...(options.tmp ? [{ name: "tmp", mountPath: "/tmp" }] : []),
                ...(options.postgresSocket ? [{ name: "postgres-socket", mountPath: "/var/run/postgresql" }] : [])],
              resources: { requests: { cpu: "250m", memory: "256Mi" }, limits: { cpu: "2", memory: "4Gi" } } }],
          },
        },
      }),
      metadata: { namespace: this.namespace, name },
    };
    if (options.validateManifest) await this.command(["create", "--dry-run=server", "-f", "-"], JSON.stringify(manifest));
    await this.command(["create", "-f", "-"], JSON.stringify(this.aksHost ? manifest : resource("kubernetes.m.crossplane.io/v1alpha1", "Object", name, {
      providerConfigRef: { name: provider, kind: "ProviderConfig" },
      forProvider: { manifest },
    })));
    for (let attempt = 0; attempt < 45; attempt++) {
      const pods = await this.command(["get", "pods", "-l", `${runLabel}=${name}`, "-o", "json"]);
      const item = podList.parse(JSON.parse(pods.toString())).items[0];
      if (item) {
        await this.command(["wait", "--for=condition=Ready", this.aksHost ? "--timeout=10m" : "--timeout=90s", `pod/${item.metadata.name}`]);
        return item.metadata.name;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error("The verifier job did not start.");
  }

  exec(pod: string, args: string[], input?: Buffer, maxBuffer?: number) {
    return this.command(["exec", ...(input ? ["-i"] : []), pod, "--", ...args], input, maxBuffer);
  }

  async close() {
    if (snapshotNamespace.safeParse(this.namespace).success) throw new Error("Snapshot namespaces are operator-managed.");
    if (!this.aksHost) {
      await this.command(["delete", "objects.kubernetes.m.crossplane.io", "--all", "--wait=true", "--timeout=60s"]);
      await this.kubectl(["delete", "namespace", this.namespace, "--ignore-not-found", "--wait=true", "--timeout=60s"]);
      return;
    }
    await this.kubectl(["--request-timeout=5s", "delete", "namespace", this.namespace, "--ignore-not-found", "--wait=false"]);
    const deadline = Date.now() + 180_000;
    do {
      const namespace = await this.kubectl(["--request-timeout=5s", "get", "namespace", this.namespace, "--ignore-not-found", "-o", "name"]);
      if (!namespace.toString().trim()) return;
      await new Promise(resolve => setTimeout(resolve, 1000));
    } while (Date.now() < deadline);
    throw new Error("Timed out waiting for the verifier namespace to be deleted.");
  }
}

/** Import Verifier Image. */
export async function importVerifierImage(image: string, imageDigest: string, bytes: Buffer) {
  pinnedImage.parse(image);
  digest.parse(imageDigest);
  if (!image.endsWith(`@${imageDigest}`)) throw new Error("Candidate image digest mismatch.");
  const node = "tf4-verify-control-plane";
  const proc = run("docker", ["exec", "-i", node, "ctr", "-n", "k8s.io", "images", "import", "--digests", "-"],
    { timeout: 90_000, maxBuffer: 2_000_000 });
  proc.child.stdin?.on("error", () => {});
  proc.child.stdin?.end(bytes);
  await proc;
  const tag = image.replace(/@sha256:[a-f0-9]+$/, ":run");
  const listed = await run("docker", ["exec", node, "ctr", "-n", "k8s.io", "images", "ls",
    `name==${tag}`], { timeout: 15_000 });
  const observed = listed.stdout.split("\n").find(line => line.startsWith(`${tag} `))?.split(/\s+/u)[2];
  if (observed !== imageDigest) throw new Error("The candidate digest was not imported into verification kind.");
  await run("docker", ["exec", node, "ctr", "-n", "k8s.io", "images", "tag", "--force", tag, image], { timeout: 15_000 });
}

/** Returns running Verifier Image. */
export async function runningVerifierImage(image: string, observedId: string, allowKindLookup = true) {
  pinnedImage.parse(image);
  const expectedDigest = image.slice(image.lastIndexOf("@") + 1);
  const observed = observedId.replace(/^(?:docker-pullable|containerd|docker):\/\//, "");
  if (observed === image || observed === expectedDigest) return true;
  if (!allowKindLookup) return false;
  if (!digest.safeParse(observed).success && !pinnedImage.safeParse(observed).success) return false;
  const { stdout } = await run("docker", ["exec", "tf4-verify-control-plane", "crictl", "inspecti", image],
    { maxBuffer: 1_000_000, timeout: 15_000 });
  const expected = z.object({ status: z.object({ id: digest, repoDigests: z.array(z.string()) }) }).parse(JSON.parse(stdout)).status;
  return expected.repoDigests.includes(image) && (observed === expected.id || expected.repoDigests.includes(observed));
}
