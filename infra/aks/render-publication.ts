// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { isIP } from "node:net";
import { publisher, publishJob } from "../../src/engine/publish-target.ts";

export function publicationResources(namespace: string, registry: string, image: string, claim: string, cidrs: string[]) {
  if (!image.startsWith(`${registry}/transforge4/`)) throw new Error("Publisher image must use the deployment registry.");
  const sample = publishJob("https://git.example.test/fixture/fixture", "fixture", false, false, {
    TF4_PUBLICATION_MODE: "aks", TF4_AGENT_NAMESPACE: namespace,
    TF4_CANDIDATE_PUBLISH_IMAGE: image, TF4_CANDIDATE_PUBLISH_PVC: claim,
  });
  if (!cidrs.length || cidrs.some(cidr => {
    const [address, prefix, extra] = cidr.split("/");
    const family = isIP(address ?? "");
    return !family || extra !== undefined || !/^[1-9][0-9]*$/.test(prefix ?? "") || Number(prefix) > (family === 4 ? 32 : 128);
  })) throw new Error("Configure explicit destination CIDRs for publisher HTTPS egress.");
  const name = `tf4-publisher-${namespace}`;
  const matchLabels = { "tf4.transforge.io/publisher": "true" };
  const role = { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name };
  const account = { kind: "ServiceAccount", name: "tf4-worker", namespace };
  const metadata = { name, namespace };
  const rules = [
    "object.metadata.name.matches('^tf4-publish-[a-f0-9]{24}$') && (!has(object.spec.manualSelector) || !object.spec.manualSelector) && (!has(object.spec.parallelism) || object.spec.parallelism == 1) && (!has(object.spec.completions) || object.spec.completions == 1) && object.spec.activeDeadlineSeconds == 120 && object.spec.backoffLimit == 0 && object.spec.ttlSecondsAfterFinished == 600",
    "has(object.spec.template.metadata.labels) && object.spec.template.metadata.labels.all(k, k in ['tf4.transforge.io/publisher','batch.kubernetes.io/controller-uid','batch.kubernetes.io/job-name','controller-uid','job-name']) && object.spec.template.metadata.labels['tf4.transforge.io/publisher'] == 'true' && (!has(object.spec.template.metadata.annotations) || size(object.spec.template.metadata.annotations) == 0)",
    "p.restartPolicy == 'Never' && p.automountServiceAccountToken == false && (!has(p.serviceAccountName) || p.serviceAccountName == 'default') && (!has(p.serviceAccount) || p.serviceAccount == 'default')",
    "(!has(p.hostNetwork) || !p.hostNetwork) && (!has(p.hostPID) || !p.hostPID) && (!has(p.hostIPC) || !p.hostIPC) && !has(p.nodeName) && !has(p.hostAliases) && !has(p.dnsConfig) && (!has(p.dnsPolicy) || p.dnsPolicy == 'ClusterFirst') && !has(p.runtimeClassName)",
    "has(p.securityContext) && p.securityContext.runAsNonRoot == true && p.securityContext.runAsUser == 1000 && p.securityContext.runAsGroup == 1000 && p.securityContext.seccompProfile.type == 'RuntimeDefault' && !has(p.securityContext.sysctls) && !has(p.securityContext.seLinuxOptions) && !has(p.securityContext.windowsOptions)",
    "size(p.containers) == 1 && !has(p.initContainers) && !has(p.ephemeralContainers) && size(p.imagePullSecrets) == 1 && p.imagePullSecrets[0].name == 'tf4-image-pull'",
    `c.name == 'publisher' && c.image == ${JSON.stringify(image)} && c.imagePullPolicy == 'IfNotPresent' && !has(c.args) && !has(c.envFrom) && !has(c.ports) && !has(c.lifecycle) && !has(c.livenessProbe) && !has(c.readinessProbe) && !has(c.startupProbe) && !has(c.volumeDevices) && (!has(c.stdin) || !c.stdin) && (!has(c.tty) || !c.tty)`,
    "size(c.env) == 1 && c.env[0].name == 'HOME' && c.env[0].value == '/tmp' && !has(c.env[0].valueFrom)",
    "(!has(c.terminationMessagePath) || c.terminationMessagePath == '/dev/termination-log') && (!has(c.terminationMessagePolicy) || c.terminationMessagePolicy == 'File')",
    "c.securityContext.allowPrivilegeEscalation == false && c.securityContext.readOnlyRootFilesystem == true && c.securityContext.capabilities.drop == ['ALL'] && !has(c.securityContext.capabilities.add) && (!has(c.securityContext.privileged) || !c.securityContext.privileged) && !has(c.securityContext.runAsUser) && !has(c.securityContext.runAsGroup) && !has(c.securityContext.seLinuxOptions) && !has(c.securityContext.windowsOptions) && !has(c.securityContext.procMount)",
    `size(c.command) in [5, 6, 7] && c.command[0] == 'node' && c.command[1] == '-e' && c.command[2] == ${JSON.stringify(publisher)} && c.command[3].matches('^https://[A-Za-z0-9.-]+/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') && c.command[4].matches('^tf4/[a-z0-9][a-z0-9-]{0,95}(-parity-pending|-candidates/(wave-[1-9][0-9]{0,7}-)?verify-[0-9]{1,8}(-replay-[a-f0-9-]{36})?)?$') && (size(c.command) == 5 || (size(c.command) == 6 && c.command[5] == 'probe') || (size(c.command) == 7 && c.command[5] == 'checkpoint' && c.command[6].matches('^[a-f0-9]{40}$')))`,
    `size(p.volumes) == (size(c.command) == 6 ? 2 : 3) && p.volumes.exists(v, v.name == 'credentials' && has(v.secret) && v.secret.secretName == 'tf4-git') && p.volumes.exists(v, v.name == 'scratch' && has(v.emptyDir) && quantity(v.emptyDir.sizeLimit).compareTo(quantity('512Mi')) == 0) && (size(c.command) == 6 || p.volumes.exists(v, v.name == 'bundle' && has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == ${JSON.stringify(claim)} && v.persistentVolumeClaim.readOnly == true))`,
    "size(c.volumeMounts) == size(p.volumes) && c.volumeMounts.all(m, !has(m.subPathExpr) && !has(m.mountPropagation) && ((m.name == 'credentials' && m.mountPath == '/work/credentials' && m.readOnly == true && !has(m.subPath)) || (m.name == 'scratch' && m.mountPath == '/tmp' && !has(m.subPath)) || (m.name == 'bundle' && m.mountPath == '/work/input' && m.readOnly == true && m.subPath.matches('^[a-z0-9][a-z0-9-]{0,95}/publish(/checkpoint-[a-f0-9-]{36})?$') && c.command[4].startsWith('tf4/' + m.subPath.split('/')[0]))))",
  ];
  return {
    sample,
    resources: { apiVersion: "v1", kind: "List", items: [
      { apiVersion: "rbac.authorization.k8s.io/v1", kind: "Role", metadata,
        rules: [{ apiGroups: ["batch"], resources: ["jobs"], verbs: ["create"] }] },
      { apiVersion: "rbac.authorization.k8s.io/v1", kind: "RoleBinding", metadata, roleRef: role, subjects: [account] },
      { apiVersion: "admissionregistration.k8s.io/v1", kind: "ValidatingAdmissionPolicy", metadata: { name }, spec: {
        failurePolicy: "Fail",
        matchConstraints: { resourceRules: [{ apiGroups: ["batch"], apiVersions: ["v1"], operations: ["CREATE"], resources: ["jobs"] }] },
        matchConditions: [{ name: "worker", expression: `request.userInfo.username == 'system:serviceaccount:${namespace}:tf4-worker' && request.namespace == '${namespace}'` }],
        variables: [{ name: "pod", expression: "object.spec.template.spec" }, { name: "container", expression: "variables.pod.containers[0]" }],
        validations: rules.map(expression => ({ expression: expression.replace(/\bp\./g, "variables.pod.").replace(/\bc\./g, "variables.container."),
          message: "Worker Jobs must match the approved publisher contract." })),
      } },
      { apiVersion: "admissionregistration.k8s.io/v1", kind: "ValidatingAdmissionPolicyBinding", metadata: { name },
        spec: { policyName: name, validationActions: ["Deny"] } },
      { apiVersion: "networking.k8s.io/v1", kind: "NetworkPolicy", metadata, spec: {
        podSelector: { matchLabels }, policyTypes: ["Egress"],
        egress: [{ to: cidrs.map(cidr => ({ ipBlock: { cidr } })), ports: [{ protocol: "TCP", port: 443 }] }],
      } },
    ] },
  };
}

if (import.meta.main) {
  const [mode, namespace, registry, image, claim, cidrs] = process.argv.slice(2);
  if (!namespace || !registry || !image || !claim || !cidrs) throw new Error("Missing publisher configuration.");
  const { sample, resources } = publicationResources(namespace, registry, image, claim, cidrs.split(","));
  const pod = { apiVersion: "v1", kind: "Pod", metadata: sample.metadata, spec: sample.spec.template.spec };
  if (mode === "pod" || mode === "job" || mode === "resources")
    process.stdout.write(JSON.stringify(mode === "pod" ? pod : mode === "job" ? sample : resources));
  else throw new Error("Unknown publication render mode.");
}
