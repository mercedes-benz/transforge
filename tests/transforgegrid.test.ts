// Tests transforgegrid.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { runQueue } from "../src/esb/run-queue.ts";

const manifest = (file: string) => parse(readFileSync(`infra/crossplane/grid-${file}.yaml`, "utf8"));

test("all TransforgeGrid compositions scale DBOS dispatch workers by the real waiting queue", () => {
  const xrd = manifest("xrd");
  assert.equal(xrd.spec.group, "tf4.transforge.io");
  assert.equal(xrd.spec.names.kind, "TransforgeGrid");
  assert.equal(xrd.spec.defaultCompositionRef.name, "transforgegrid-dev-local");
  for (const [mode, max] of [["dev-local", 4], ["cloud-burst", 20], ["cloud-burst-aks", 20]]) {
    const items = manifest(String(mode)).spec.pipeline[0].input.resources;
    const [auth, scaler] = items.map((item: { base: { spec: { forProvider: { manifest: unknown } } } }) => item.base.spec.forProvider.manifest);
    assert.equal(auth.kind, "TriggerAuthentication");
    assert.equal(auth.spec.secretTargetRef[0].parameter, "connection");
    assert.equal(scaler.kind, "ScaledObject");
    assert.equal(scaler.spec.scaleTargetRef.kind, "Deployment");
    assert.equal(scaler.spec.maxReplicaCount, max);
    assert.equal(scaler.spec.advanced.horizontalPodAutoscalerConfig.behavior.scaleDown.selectPolicy, "Disabled");
    assert.equal(scaler.spec.triggers[0].type, "postgresql");
    assert.equal(scaler.spec.triggers[0].metadata.query,
      `SELECT count(*) FROM dbos.workflow_status WHERE queue_name = '${runQueue}' AND status = 'ENQUEUED'`);
  }
  assert.doesNotMatch(readFileSync("infra/kind/grid.sh", "utf8"), /grid-cloud-/);
});

test("cloud grids bind their platform node pool and private Postgres to an S3-backed grid", () => {
  for (const [mode, nodeKind, postgresKind, publicAccess] of [
    ["cloud-burst", "NodeGroup", "Instance", "publiclyAccessible"],
    ["cloud-burst-aks", "KubernetesClusterNodePool", "FlexibleServer", "publicNetworkAccessEnabled"],
  ] as const) {
    const { resources } = manifest(mode).spec.pipeline[0].input;
    const cloud = Object.fromEntries(resources.map((resource: { name: string; base: { kind: string } }) => [resource.name, resource]));
    assert.equal(cloud["node-pool"].base.kind, nodeKind);
    assert.equal(cloud.postgres.base.kind, postgresKind);
    assert.equal(cloud.postgres.base.spec.forProvider[publicAccess], false);
    assert.ok(cloud.postgres.patches.some((patch: { fromFieldPath: string; toFieldPath: string }) =>
      patch.fromFieldPath === "spec.cloud.postgresAdminSecret" && /[Pp]asswordSecretRef\.name$/.test(patch.toFieldPath)));
    assert.equal(cloud.artifacts.base.kind, "Bucket");
    assert.ok(Object.values(cloud["artifact-access"].base.spec.forProvider).every(value => value === true));
    assert.equal(cloud["artifact-encryption"].base.spec.forProvider.rule[0].applyServerSideEncryptionByDefault.sseAlgorithm, "AES256");
    assert.equal(cloud.bindings.base.spec.forProvider.manifest.kind, "ConfigMap");
    assert.ok(cloud.bindings.patches.some((patch: { fromFieldPath: string; toFieldPath: string }) =>
      patch.fromFieldPath === "spec.cloud.bucketName" && patch.toFieldPath.endsWith(".TF4_ARTIFACT_BUCKET")));
  }
});
