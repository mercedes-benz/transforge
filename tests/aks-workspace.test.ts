// Verifies the AKS AgentRun workload uses run-scoped artifact transfer and POSIX staging.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse, parseAllDocuments } from "yaml";

function renderWorkspace(env: NodeJS.ProcessEnv = {}, args: string[] = []) {
  const image = "exampleregistry.azurecr.io/transforge4/runtime@sha256:" + "a".repeat(64);
  return parse(execFileSync(process.execPath, ["infra/aks/render-agent-workspaces.mjs", image, ...args], { encoding: "utf8", env }));
}

test("the AKS workspace composition stages before sidecars and mounts only its run transfer directory", () => {
  const image = "exampleregistry.azurecr.io/transforge4/runtime@sha256:" + "a".repeat(64);
  const manifest = renderWorkspace();
  const [{ base, patches }] = manifest.spec.pipeline[0].input.resources;
  const job = base.spec.forProvider.manifest;
  const pod = job.spec.template.spec;
  assert.equal(job.metadata.namespace, "transforge4");
  assert.equal(pod.automountServiceAccountToken, false);
  assert.deepEqual(pod.nodeSelector, { "kubernetes.azure.com/agentpool": "agents" });
  assert.deepEqual(pod.tolerations, [{ key: "workload", operator: "Equal", value: "tf4-agents", effect: "NoSchedule" }]);
  assert.equal(pod.initContainers[0].image, image);
  assert.equal(pod.containers[0].securityContext.readOnlyRootFilesystem, true);
  assert.ok(pod.containers[0].volumeMounts.some((mount: { name: string; mountPath: string }) =>
    mount.name === "display" && mount.mountPath === "/tmp"));
  assert.ok(pod.volumes.some((volume: { name: string; emptyDir?: unknown }) => volume.name === "display" && volume.emptyDir));
  assert.deepEqual(pod.volumes.slice(0, 2), [
    { name: "stage", emptyDir: { sizeLimit: "20Gi" } },
    { name: "transfer", persistentVolumeClaim: { claimName: "runs" } },
  ]);
  assert.ok(pod.volumes.every((volume: { hostPath?: unknown }) => !volume.hostPath));
  const scopedMounts = patches.filter((patch: { toFieldPath?: string }) => patch.toFieldPath?.endsWith(".subPath"));
  assert.deepEqual(scopedMounts.map((patch: { fromFieldPath: string; toFieldPath: string }) =>
    [patch.fromFieldPath, patch.toFieldPath.split(".spec.").at(-1)]), [
    ["spec.runDir", "initContainers[0].volumeMounts[1].subPath"],
    ["spec.runDir", "containers[0].volumeMounts[1].subPath"],
  ]);
  assert.ok(patches.some((patch: { toFieldPath?: string }) => patch.toFieldPath?.endsWith(".initContainers[3]")));
});

test("AKS workspace placement follows the configured pool and workload taint", () => {
  const manifest = renderWorkspace({ TF4_AKS_AGENT_POOL: "builds", TF4_AKS_AGENT_TAINT_VALUE: "tf4-builds" });
  const pod = manifest.spec.pipeline[0].input.resources[0].base.spec.forProvider.manifest.spec.template.spec;
  assert.deepEqual(pod.nodeSelector, { "kubernetes.azure.com/agentpool": "builds" });
  assert.deepEqual(pod.tolerations, [{ key: "workload", operator: "Equal", value: "tf4-builds", effect: "NoSchedule" }]);
});

test("the isolated workspace scopes live output to a turn on its own claim", () => {
  const manifest = renderWorkspace({}, ["isolated-workspace", "isolated-runs"]);
  const [{ base, patches }] = manifest.spec.pipeline[0].input.resources;
  const { spec: { template } } = base.spec.forProvider.manifest;
  assert.equal(manifest.metadata.name, "isolated-workspace");
  assert.equal(template.metadata.labels["tf4.transforge.io/workspace"], "isolated-workspace");
  assert.equal(template.spec.volumes[1].persistentVolumeClaim.claimName, "isolated-runs");
  assert.equal(template.spec.volumes[2].configMap.name, "isolated-workspace");
  const [agent] = template.spec.containers;
  assert.equal(agent.command.at(-1), "live-output");
  assert.deepEqual(agent.volumeMounts.at(-1), { name: "transfer", mountPath: "/work/output" });
  const binding = patches.find((patch: { toFieldPath?: string }) =>
    patch.toFieldPath?.endsWith(`volumeMounts[${agent.volumeMounts.length - 1}].subPath`));
  assert.equal(binding.fromFieldPath, "spec.runDir");
  assert.equal(binding.transforms[0].string.fmt, "%s/output");
});

test("the AKS worker uses an explicit cluster CA and projected service account token file", () => {
  const documents = (path: string) => parseAllDocuments(readFileSync(path, "utf8")).map(document => document.toJS());
  const { data } = documents("infra/aks/worker-access.yaml").find(item => item.metadata.name === "tf4-worker-kubeconfig");
  const config = parse(data.config);
  const tokenRoot = "/var/run/secrets/kubernetes.io/serviceaccount";
  assert.deepEqual(config.clusters[0].cluster, {
    server: "https://kubernetes.default.svc",
    "certificate-authority": `${tokenRoot}/ca.crt`,
  });
  assert.deepEqual(config.users[0].user, { tokenFile: `${tokenRoot}/token` });
  const { spec: { template: { spec: pod } } } = documents("infra/aks/runtime.yaml").find(item => item.metadata.name === "worker");
  const [worker] = pod.containers;
  assert.equal(pod.automountServiceAccountToken, true);
  assert.deepEqual(pod.volumes.find((item: { name: string }) => item.name === "kubeconfig"), {
    name: "kubeconfig", configMap: { name: "tf4-worker-kubeconfig" },
  });
  assert.ok(worker.env.some((item: { name: string; value: string }) => item.name === "KUBECONFIG" && item.value === "/etc/tf4-worker/config"));
  assert.deepEqual(worker.volumeMounts.find((item: { name: string }) => item.name === "kubeconfig"), {
    name: "kubeconfig", mountPath: "/etc/tf4-worker", readOnly: true,
  });
});
