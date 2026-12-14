// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import YAML from "yaml";
import { z } from "zod";

const name = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(60);
const settings = z.strictObject({
  namespace: name.regex(/^tf4-tenant-/),
  worker: name,
  provider: z.enum(["provider-kubernetes", "tf4-verifier-kubernetes"]),
  composition: name,
  images: z.array(z.string().regex(/^(?:[a-z0-9./:_-]+@sha256:[a-f0-9]{64}|tf4\/agent-fake:0\.1\.0)$/)).min(1).max(20),
  secrets: z.array(name).max(20),
  admissionReaders: z.array(z.strictObject({ namespace: name, worker: name })).max(50).default([]),
  local: z.boolean(),
});

export function tenantResources(input) {
  const { namespace, worker, provider, composition, local, images, secrets, admissionReaders } = settings.parse(input);
  if (["default", "tf4-worker"].includes(worker) || ["agentrun-job", "agentrun-aks-workspace"].includes(composition) ||
      (local && (secrets.length || images.some(image => image !== "tf4/agent-fake:0.1.0"))) ||
      (!local && images.includes("tf4/agent-fake:0.1.0"))) throw new Error("Invalid tenant isolation settings.");
  const resource = (apiVersion, kind, name, fields = {}) => ({
    apiVersion, kind, metadata: { name, namespace }, ...fields,
  });
  const identity = (name, namespace) => ({ kind: "ServiceAccount", name, namespace });
  const role = (name, subjects, rules) => [
    resource("rbac.authorization.k8s.io/v1", "Role", name, { rules }),
    resource("rbac.authorization.k8s.io/v1", "RoleBinding", name, {
      subjects, roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name },
    }),
  ];
  const rw = (apiGroups, resources) => ({ apiGroups, resources, verbs: ["get", "list", "watch", "create", "patch", "update", "delete"] });
  const declarations = [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: namespace } },
    resource("v1", "ResourceQuota", "tenant", { spec: { hard: {
      pods: "8", "count/jobs.batch": "16", "count/agentruns.tf4.transforge.io": "16",
      "requests.cpu": "8", "requests.memory": "16Gi", "limits.cpu": "16", "limits.memory": "32Gi",
    } } }),
    resource("v1", "LimitRange", "tenant", { spec: { limits: [{
      type: "Container", default: { cpu: "1", memory: "1Gi" }, defaultRequest: { cpu: "100m", memory: "128Mi" },
      max: { cpu: "8", memory: "16Gi" },
    }] } }),
    resource("networking.k8s.io/v1", "NetworkPolicy", "tenant-deny", {
      spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"] },
    }),
    resource("v1", "ServiceAccount", worker, { automountServiceAccountToken: false }),
    resource("kubernetes.m.crossplane.io/v1alpha1", "ProviderConfig", "in-cluster", { spec: { credentials: { source: "InjectedIdentity" } } }),
    ...role("tenant-reconciler", [identity(provider, "crossplane-system")], [
      rw(["batch"], ["jobs"]), rw([""], ["configmaps"]), { apiGroups: [""], resources: ["pods"], verbs: ["get", "list", "watch"] },
    ]),
    ...role("tenant-dispatcher", [identity(worker, namespace)], [
      rw(["tf4.transforge.io"], ["agentruns", "agentassets"]),
      { apiGroups: [""], resources: ["pods", "configmaps"], verbs: ["get", "list", "watch"] },
      { apiGroups: [""], resources: ["resourcequotas", "limitranges"], resourceNames: ["tenant"], verbs: ["get"] },
      { apiGroups: ["networking.k8s.io"], resources: ["networkpolicies"], resourceNames: ["tenant-deny"], verbs: ["get"] },
      { apiGroups: ["kyverno.io"], resources: ["policies"], resourceNames: ["tenant-agentrun", "tf4-verify-images"], verbs: ["get"] },
    ]),
    ...(admissionReaders.length ? role("tenant-admission-inventory", admissionReaders.map(reader => identity(reader.worker, reader.namespace)), [
      { apiGroups: ["tf4.transforge.io"], resources: ["agentruns"], verbs: ["list"] },
    ]) : []),
    resource("kyverno.io/v1", "Policy", "tenant-agentrun", { spec: { background: false, rules: [{
      name: "restrict-agentrun", match: { any: [{ resources: { kinds: ["tf4.transforge.io/v1alpha1/AgentRun"], operations: ["CREATE", "UPDATE"] },
        subjects: [identity(worker, namespace)] }] },
      validate: { failureAction: "Enforce", cel: { expressions: [
        `has(object.spec.crossplane) && has(object.spec.crossplane.compositionRef) && object.spec.crossplane.compositionRef.name == ${JSON.stringify(composition)}`,
        "!has(object.spec.crossplane.compositionSelector) && !has(object.spec.crossplane.compositionRevisionSelector)",
        "(!has(object.spec.crossplane.resourceRefs) && !has(object.spec.crossplane.compositionRevisionRef)) || " +
          "(oldObject != null && object.spec.crossplane == oldObject.spec.crossplane)",
        "object.spec.runDir.matches('^[a-z0-9-]+/agent/[0-9]{3,}-[a-zA-Z0-9_-]+$')",
        ...["image", "vncImage", "stagehandTargetImage", "stagehandVncTargetImage"].map(field =>
          `!has(object.spec.${field}) || object.spec.${field} in ${JSON.stringify(images)}`),
        secrets.length ? `!has(object.spec.secretName) || object.spec.secretName in ${JSON.stringify(secrets)}` : "!has(object.spec.secretName)",
        secrets.length ? `!has(object.spec.formSecretName) || object.spec.formSecretName in ${JSON.stringify(secrets)}` : "!has(object.spec.formSecretName)",
        ...(local ? ["object.spec.runtime == 'fake'"] : []),
      ].map(expression => ({ expression, message: "AgentRun violates the tenant execution policy." })) } },
    }, {
      name: "restrict-asset-composition", match: { any: [{ resources: { kinds: ["tf4.transforge.io/v1alpha1/AgentAssets"],
        operations: ["CREATE", "UPDATE"] }, subjects: [identity(worker, namespace)] }] },
      validate: { failureAction: "Enforce", cel: { expressions: [{
        expression: "!has(object.spec.crossplane) || ((!has(object.spec.crossplane.compositionRef) || " +
          "object.spec.crossplane.compositionRef.name == 'agentassets-configmap') && !has(object.spec.crossplane.compositionSelector) && " +
          "!has(object.spec.crossplane.compositionRevisionSelector) && ((!has(object.spec.crossplane.resourceRefs) && " +
          "!has(object.spec.crossplane.compositionRevisionRef)) || (oldObject != null && object.spec.crossplane == oldObject.spec.crossplane)))",
        message: "AgentAssets must use the namespace-local asset composition.",
      }] } },
    }] } }),
  ];
  if (local) {
    const copy = YAML.parse(readFileSync(new URL("composition.yaml", import.meta.url), "utf8"));
    copy.metadata.name = composition;
    const job = copy.spec.pipeline[0].input.resources[0];
    job.base.spec.forProvider.manifest.metadata.namespace = namespace;
    for (const patch of job.patches) for (const transform of patch.transforms ?? []) {
      if (transform.string?.fmt?.startsWith("/tf4-runs/"))
        transform.string.fmt = transform.string.fmt.replace("/tf4-runs/", `/tf4-runs/${namespace}/`);
    }
    declarations.push(copy);
  }
  return declarations;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.stdout.write(tenantResources(JSON.parse(readFileSync(0, "utf8"))).map(doc => YAML.stringify(doc)).join("---\n"));
