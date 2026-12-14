// Derives the AKS POSIX-workspace composition from the standard AgentRun Job.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import process from "node:process";
import YAML from "yaml";

const [stageImage, compositionName = "agentrun-aks-workspace", runsClaim = "runs", namespace = "transforge4"] = process.argv.slice(2);
if (!/^[a-z0-9]{5,50}\.azurecr\.io\/transforge4\/runtime@sha256:[0-9a-f]{64}$/.test(stageImage ?? ""))
  throw new Error("Expected the pinned TF4 workspace staging image.");
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
if (!label.test(compositionName) || !label.test(runsClaim) || !label.test(namespace) ||
    (namespace !== "transforge4" && compositionName === "agentrun-aks-workspace") ||
    (compositionName === "agentrun-aks-workspace") !== (runsClaim === "runs"))
  throw new Error("Expected a separate composition and runs claim for an isolated runtime.");
const isolated = runsClaim !== "runs";
const composition = YAML.parse(readFileSync("infra/crossplane/composition.yaml", "utf8"));
composition.metadata.name = compositionName;
const resource = composition.spec.pipeline[0].input.resources[0];
const job = resource.base.spec.forProvider.manifest;
job.metadata.namespace = namespace;
const pod = job.spec.template.spec;
pod.terminationGracePeriodSeconds = 60;
const pool = process.env.TF4_AKS_AGENT_POOL ?? "agents";
const workload = process.env.TF4_AKS_AGENT_TAINT_VALUE ?? "tf4-agents";
if (!/^[a-z][a-z0-9]{0,11}$/.test(pool) || !/^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,61}[A-Za-z0-9])?$/.test(workload))
  throw new Error("Expected a valid AKS agent pool name and workload taint value.");
pod.nodeSelector = { ...pod.nodeSelector, "kubernetes.azure.com/agentpool": pool };
pod.tolerations = [...pod.tolerations ?? [], { key: "workload", operator: "Equal", value: workload, effect: "NoSchedule" }];
Object.assign(pod.securityContext, { runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 });
pod.imagePullSecrets = [{ name: "tf4-image-pull" }];
const [agent] = pod.containers;
agent.command = ["node", "/tf4-transfer/agent-workspace.mjs"];
agent.volumeMounts = [
  { name: "stage", mountPath: "/work" }, { name: "transfer", mountPath: "/transfer" },
  { name: "bootstrap", mountPath: "/tf4-transfer", readOnly: true }, ...agent.volumeMounts.slice(3),
];
pod.volumes = [
  { name: "stage", emptyDir: { sizeLimit: "20Gi" } },
  { name: "transfer", persistentVolumeClaim: { claimName: runsClaim } },
  { name: "bootstrap", configMap: { name: compositionName } }, ...pod.volumes.slice(3),
];
pod.initContainers = [{
  name: "stage-workspace", image: stageImage, command: ["node", "/tf4-transfer/agent-workspace.mjs", "stage"],
  securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } },
  resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { cpu: "1", memory: "512Mi" } },
  volumeMounts: [{ name: "stage", mountPath: "/work" }, { name: "transfer", mountPath: "/transfer", readOnly: true },
    { name: "bootstrap", mountPath: "/tf4-transfer", readOnly: true }],
}];
const transfer = "spec.forProvider.manifest.spec.template.spec";
resource.patches = resource.patches.filter(patch => !patch.toFieldPath?.endsWith(".hostPath.path"));
for (const patch of resource.patches) {
  if (patch.toFieldPath?.includes(".initContainers["))
    patch.toFieldPath = patch.toFieldPath.replace(/initContainers\[(\d+)\]/, (_, n) => `initContainers[${Number(n) + 1}]`);
  for (const item of patch.transforms ?? []) {
    if (item.string?.fmt?.includes('"name":"input","mountPath":"/work/input"'))
      item.string.fmt = item.string.fmt.replace('"name":"input","mountPath":"/work/input"',
        '"name":"stage","mountPath":"/work/input","subPath":"input"');
  }
}
for (const mount of ["initContainers[0].volumeMounts[1]", "containers[0].volumeMounts[1]"]) {
  resource.patches.push({ type: "FromCompositeFieldPath", fromFieldPath: "spec.runDir", toFieldPath: `${transfer}.${mount}.subPath`,
    policy: { fromFieldPath: "Required" } });
}
if (isolated) {
  job.spec.template.metadata = { labels: { "tf4.transforge.io/workspace": compositionName } };
  agent.command.push("live-output");
  agent.volumeMounts.push({ name: "transfer", mountPath: "/work/output" });
  resource.patches.push({ type: "FromCompositeFieldPath", fromFieldPath: "spec.runDir",
    toFieldPath: `${transfer}.containers[0].volumeMounts[${agent.volumeMounts.length - 1}].subPath`,
    transforms: [{ type: "string", string: { type: "Format", fmt: "%s/output" } }],
    policy: { fromFieldPath: "Required" } });
} else {
  resource.patches.push(
    { type: "FromCompositeFieldPath", fromFieldPath: "spec.liveOutput",
      toFieldPath: `${transfer}.containers[0].command[2]`,
      transforms: [{ type: "string", string: { type: "Format", fmt: "%.0slive-output" } }] },
    { type: "CombineFromComposite", toFieldPath: `${transfer}.containers[0].volumeMounts[${agent.volumeMounts.length}]`,
      combine: { variables: [{ fromFieldPath: "spec.liveOutput" }, { fromFieldPath: "spec.runDir" }],
        strategy: "string", string: { fmt: '%.0s{"name":"transfer","mountPath":"/work/output","subPath":"%s/output"}' } },
      transforms: [{ type: "convert", convert: { toType: "object", format: "json" } }] },
  );
}
resource.patches.push(
  { type: "FromCompositeFieldPath", fromFieldPath: "spec.azureWorkloadIdentity",
    toFieldPath: "spec.forProvider.manifest.spec.template.metadata.labels[azure.workload.identity/use]",
    policy: { fromFieldPath: "Optional" } },
  { type: "FromCompositeFieldPath", fromFieldPath: "spec.azureWorkloadIdentity", toFieldPath: `${transfer}.serviceAccountName`,
    transforms: [{ type: "string", string: { type: "Format", fmt: "%.0stf4-azure-openai" } }],
    policy: { fromFieldPath: "Optional" } },
);
process.stdout.write(YAML.stringify(composition));
