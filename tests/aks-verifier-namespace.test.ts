// Checks AKS verifier namespace isolation and the worker source mount.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse, parseAllDocuments } from "yaml";
import { VerifyNamespace } from "../src/checks/verify-kind.ts";

test("the production runtime has no OpenSSH dependency and runs as a non-root user", () => {
  const runtime = readFileSync("infra/aks/runtime.Dockerfile", "utf8").split(/^FROM /m).at(-1);
  assert.doesNotMatch(runtime ?? "", /\bopenssh-client\b/);
  assert.match(runtime ?? "", /^USER 1000:1000$/m);
});

test("only AKS verifier namespace creation adds the tf4-verify label to restricted pod security", async () => {
  for (const aks of [false, true]) {
    const manifests: string[] = [];
    let polls = 0;
    const cluster = new VerifyNamespace(async (args, input) => {
      if (args.includes("rolebinding")) {
        assert.deepEqual(args.slice(2), ["--request-timeout=2s", "get", "rolebinding", "tf4-verifier-worker"]);
        if (++polls === 1) throw new Error("Not ready");
      }
      if (typeof input === "string") manifests.push(input);
      return Buffer.alloc(0);
    }, undefined, aks ? "fixtureacr.azurecr.io" : undefined);
    await cluster.create();
    const [first] = manifests;
    assert.ok(first);
    const namespace = JSON.parse(first);
    assert.equal(namespace.kind, "Namespace");
    assert.match(namespace.metadata.name, /^tf4-verify-[a-f0-9]{16}$/);
    assert.deepEqual(namespace.metadata.labels, {
      "pod-security.kubernetes.io/enforce": "restricted",
      ...(aks && { "tf4-verify": "true" }),
    });
    assert.equal(polls, aks ? 2 : 0);
    assert.deepEqual(JSON.parse(manifests[1] ?? "{}").items.map((item: { kind: string }) => item.kind),
      aks ? ["NetworkPolicy"] : ["NetworkPolicy", "ProviderConfig", "Role", "RoleBinding"]);
  }
});

test("the only cluster grant to the worker is namespace lifecycle; Kyverno links workload access locally", () => {
  const load = (file: string) => readFileSync("infra/aks/" + file, "utf8");
  const policies = parseAllDocuments(load("worker-verifier-access.yaml")).map(doc => doc.toJSON());
  const lifecycle = parse(load("worker-verifier-lifecycle-binding.yaml"));
  const generation = parse(load("worker-verifier-provisioning.yaml")).spec.rules[0];
  const role = policies.find(doc => doc.metadata.name === lifecycle.roleRef.name);
  assert.deepEqual(role.rules, [{ apiGroups: [""], resources: ["namespaces"], verbs: ["create", "delete", "get"] }]);
  assert.equal(policies.some(doc => doc.kind === "ClusterRoleBinding"), false);
  assert.deepEqual(generation.generate.data.subjects, lifecycle.subjects);
  assert.equal(generation.generate.data.roleRef.name, "tf4-verifier-workload");
  const workload = policies.find(doc => doc.metadata.name === generation.generate.data.roleRef.name);
  assert.deepEqual(workload.rules.find((rule: { resources: string[] }) => rule.resources.includes("rolebindings")),
    { apiGroups: ["rbac.authorization.k8s.io"], resources: ["rolebindings"], resourceNames: ["tf4-verifier-worker"], verbs: ["get"] });
  const provisioner = policies.find(doc => doc.metadata.labels?.["rbac.kyverno.io/aggregate-to-background-controller"] === "true");
  assert.deepEqual(provisioner.rules, [
    { apiGroups: ["rbac.authorization.k8s.io"], resources: ["rolebindings"], verbs: ["create", "get"] },
    { apiGroups: ["rbac.authorization.k8s.io"], resources: ["clusterroles"], resourceNames: ["tf4-verifier-workload"], verbs: ["bind"] },
  ]);
  assert.equal(generation.generate.namespace, "{{ request.object.metadata.name }}");
  assert.equal(generation.match.any[0].resources.selector.matchLabels["tf4-verify"], "true");
  const guard = policies.find(doc => doc.kind === "ValidatingAdmissionPolicy");
  assert.equal(guard.spec.failurePolicy, "Fail");
  assert.match(guard.spec.variables[0].expression, /DELETE.*oldObject/);
  assert.deepEqual(policies.find(doc => doc.kind === "ValidatingAdmissionPolicyBinding").spec.validationActions, ["Deny"]);
});

test("the worker mounts the staged sources directory of the runs claim read-only", () => {
  const patch = parse(readFileSync("infra/aks/worker-source-bundle.patch.yaml", "utf8"));
  assert.equal(patch.metadata.name, "worker");
  assert.deepEqual(patch.spec.template.spec.containers[0].volumeMounts,
    [{ name: "runs", mountPath: "/tf4-runs/sources", subPath: "sources", readOnly: true }]);
});
