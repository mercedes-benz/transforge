// Renders the isolated worker's admission and release RBAC for an operator overlay.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import YAML from "yaml";

const label = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const digest = z.string().regex(/^[a-z0-9][a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/);
const inputs = z.strictObject({
  namespace: label, worker: label, workload: label, claim: label, deployment: label, composition: label,
  images: z.array(digest).min(1).max(20), secrets: z.array(label).max(20), pullSecrets: z.array(label).max(5),
});

export function renderTwinAdmission(input) {
  const { namespace, worker, workload, claim, deployment, composition, images, secrets, pullSecrets } = inputs.parse(input);
  if ([worker, workload].some(name => ["tf4-worker", "default"].includes(name)) || worker === workload ||
      claim === "runs" || composition === "agentrun-aks-workspace")
    throw new Error("The worker, runs claim, and composition must be isolated.");
  const subjects = [{ kind: "ServiceAccount", name: worker, namespace }];
  const match = (kinds, operations) => ({ any: [{ resources: { kinds, operations }, subjects }] });
  const enforce = expressions => ({ failureAction: "Enforce", cel: { expressions: expressions.map(expression => ({
    expression, message: "The request is outside the isolated twin worker contract.",
  })) } });
  const q = JSON.stringify;
  const secret = ref => `${ref} in ${q(secrets)}`;
  const container = c => [
    `${c}.image in ${q(images)}`,
    `has(${c}.securityContext) && has(${c}.securityContext.readOnlyRootFilesystem) && ${c}.securityContext.readOnlyRootFilesystem`,
    `!has(${c}.securityContext.privileged) || !${c}.securityContext.privileged`,
    `!has(${c}.envFrom) || ${c}.envFrom.all(e, !has(e.secretRef) || ${secret("e.secretRef.name")})`,
    `!has(${c}.env) || ${c}.env.all(e, !has(e.valueFrom) || !has(e.valueFrom.secretKeyRef) || ${secret("e.valueFrom.secretKeyRef.name")})`,
  ].map(v => `(${v})`).join(" && ");
  const validations = [
    [`has(variables.pod.automountServiceAccountToken) && !variables.pod.automountServiceAccountToken &&
      has(variables.pod.serviceAccountName) && variables.pod.serviceAccountName == ${q(workload)} &&
      (!has(variables.pod.serviceAccount) || variables.pod.serviceAccount == ${q(workload)})`,
    "Gate and release pods must not use a service account token."],
    [`(!has(variables.pod.hostNetwork) || !variables.pod.hostNetwork) &&
      (!has(variables.pod.hostPID) || !variables.pod.hostPID) &&
      (!has(variables.pod.hostIPC) || !variables.pod.hostIPC) && !has(variables.pod.nodeName)`, "Host access is not allowed."],
    [`!has(variables.pod.imagePullSecrets) || variables.pod.imagePullSecrets.all(s, s.name in ${q(pullSecrets)})`,
      "Image pull Secrets must be approved."],
    [`!has(variables.pod.volumes) || variables.pod.volumes.all(v,
      has(v.emptyDir) || has(v.configMap) || has(v.downwardAPI) ||
      (has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == ${q(claim)}) ||
      (has(v.secret) && ${secret("v.secret.secretName")}) ||
      (has(v.projected) && v.projected.sources.all(s, has(s.configMap) || has(s.downwardAPI) ||
        (has(s.secret) && ${secret("s.secret.name")}))))`,
    "Only the isolated claim, approved Secrets and ordinary scratch or configuration volumes are allowed."],
    ...["containers", "initContainers", "ephemeralContainers"].map(kind => [
      `!has(variables.pod.${kind}) || variables.pod.${kind}.all(c, ${container("c")})`,
      "Container images, security contexts and Secret references must be approved.",
    ]),
    [`object.kind != 'Deployment' || object.metadata.name == ${q(deployment)}`, "Only the isolated release Deployment may be changed."],
    [`object.kind != 'Deployment' || (oldObject != null && object.spec.template.metadata.labels == oldObject.spec.template.metadata.labels &&
      object.spec.selector == oldObject.spec.selector && object.spec.replicas == 1)`, "Release labels, selectors and replica count are fixed."],
    [`object.kind != 'Job' || (object.metadata.name.matches('^tf4-twin-[a-f0-9]{24}$') &&
      (!has(object.spec.manualSelector) || !object.spec.manualSelector) &&
      object.spec.template.metadata.labels.all(k, k in ['tf4.transforge.io/twin-gate', 'batch.kubernetes.io/job-name',
        'batch.kubernetes.io/controller-uid', 'job-name', 'controller-uid']))`, "Only isolated gate Jobs may be created."],
  ].map(([expression, message]) => ({ expression, message }));
  return [
    { apiVersion: "kyverno.io/v1", kind: "Policy", metadata: { name: "tf4-twin-worker-isolation", namespace,
      annotations: { "pod-policies.kyverno.io/autogen-controllers": "none" } },
    spec: { background: false, rules: [{
      name: "isolated-workload", match: match(["Job", "Pod", "Pod/ephemeralcontainers", "Deployment"], ["CREATE", "UPDATE"]),
      validate: { failureAction: "Enforce", cel: {
        variables: [{ name: "pod", expression: "object.kind == 'Pod' ? object.spec : object.spec.template.spec" }],
        expressions: validations,
      } },
    }, {
      name: "isolated-job-deletion", match: match(["Job"], ["DELETE"]),
      validate: enforce(["oldObject.metadata.name.matches('^tf4-twin-[a-f0-9]{24}$')"]),
    }, {
      name: "isolated-agent-run", match: match(["tf4.transforge.io/v1alpha1/AgentRun"], ["CREATE", "UPDATE"]),
      validate: enforce([
        "object.metadata.name.startsWith('tf4-twin-')",
        `has(object.spec.crossplane) && has(object.spec.crossplane.compositionRef) &&
          object.spec.crossplane.compositionRef.name == ${q(composition)}`,
        "(!has(object.spec.crossplane.resourceRefs) && !has(object.spec.crossplane.compositionRevisionRef)) || " +
          "(oldObject != null && object.spec.crossplane == oldObject.spec.crossplane)",
        "!has(object.spec.crossplane.compositionSelector) && !has(object.spec.crossplane.compositionRevisionSelector)",
        "object.spec.runDir.matches('^[a-z0-9-]+/agent/[0-9]{3,}-[a-zA-Z0-9_-]+$')",
        ...["image", "vncImage", "stagehandTargetImage", "stagehandVncTargetImage"].map(field =>
          `!has(object.spec.${field}) || object.spec.${field} in ${q(images)}`),
        `!has(object.spec.secretName) || ${secret("object.spec.secretName")}`,
        "!has(object.spec.assetConfigMap) || object.spec.assetConfigMap.matches('^tf4-twin-assets-[a-f0-9]{24}$')",
      ]),
    }, {
      name: "isolated-agent-run-deletion", match: match(["tf4.transforge.io/v1alpha1/AgentRun"], ["DELETE"]),
      validate: enforce(["oldObject.metadata.name.startsWith('tf4-twin-')",
        `oldObject.spec.crossplane.compositionRef.name == ${q(composition)}`]),
    }, {
      name: "isolated-agent-assets", match: match(["tf4.transforge.io/v1alpha1/AgentAssets"], ["CREATE", "UPDATE"]),
      validate: enforce(["object.metadata.name.matches('^tf4-twin-assets-[a-f0-9]{24}$')",
        `!has(object.spec.crossplane) || (
          (!has(object.spec.crossplane.compositionRef) || object.spec.crossplane.compositionRef.name == 'agentassets-configmap') &&
          !has(object.spec.crossplane.compositionSelector) && !has(object.spec.crossplane.compositionRevisionSelector) &&
          ((!has(object.spec.crossplane.resourceRefs) && !has(object.spec.crossplane.compositionRevisionRef)) ||
          (oldObject != null && has(oldObject.spec.crossplane) && object.spec.crossplane == oldObject.spec.crossplane)))`]),
    }] } },
    { apiVersion: "v1", kind: "ServiceAccount", metadata: { name: worker, namespace } },
    { apiVersion: "v1", kind: "ServiceAccount", metadata: { name: workload, namespace },
      automountServiceAccountToken: false },
    { ...YAML.parse(readFileSync(new URL("twin-worker-access.yaml", import.meta.url), "utf8")),
      metadata: { name: "tf4-twin-gate-jobs", namespace } },
    { apiVersion: "rbac.authorization.k8s.io/v1", kind: "RoleBinding", metadata: { name: "tf4-twin-gate-jobs", namespace },
      roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name: "tf4-twin-gate-jobs" }, subjects },
    { apiVersion: "rbac.authorization.k8s.io/v1", kind: "Role", metadata: { name: "tf4-twin-release", namespace },
      rules: [{ apiGroups: ["apps"], resources: ["deployments"], resourceNames: [deployment], verbs: ["get", "patch"] }] },
    { apiVersion: "rbac.authorization.k8s.io/v1", kind: "RoleBinding", metadata: { name: "tf4-twin-release", namespace },
      roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name: "tf4-twin-release" },
      subjects },
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.stdout.write(renderTwinAdmission(JSON.parse(readFileSync(0, "utf8"))).map(doc => YAML.stringify(doc)).join("---\n"));
