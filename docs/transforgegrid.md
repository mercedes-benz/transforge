<!-- Documents transforgegrid. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# TransforgeGrid

A `tf4.transforge.io/v1alpha1` `TransforgeGrid` attaches KEDA to a
Deployment of DBOS dispatch workers. Those workers consume `tf4-runs`
and create Crossplane AgentRuns; KEDA does not start agent Jobs directly.
`bash infra/kind/grid.sh` installs checksum-pinned KEDA and the kind
composition. It does not provision a worker, create a Grid claim, or enqueue
anything.

Run `node --import tsx src/console/worker.ts` in the worker Deployment from
the same clean checkout at the same absolute path used by the submitting
console. Provide `TF4_DATABASE_URL` through the worker's runtime Secret and
mount the same `TF4_RUNS_DIR` the AgentRun composition serves as
`/tf4-runs`. Worker Kubernetes credentials need access to AgentRuns,
AgentAssets, and Crossplane readiness checks, not to the model Secret.
Use a distinct, stable `DBOS__VMID` for each executor and arrange recovery
for removed executors before scaling down manually. The console's embedded
worker can still consume the queue.

In the namespace of the Deployment (the default kind bootstrap authorizes
`tf4`), supply a separate scaler Secret with key `connection` containing a
PostgreSQL connection string. Prefer a role with only schema usage and read
access for the scaler query. Never use the model Secret for this purpose.

```yaml
apiVersion: tf4.transforge.io/v1alpha1
kind: TransforgeGrid
metadata:
  name: local
  namespace: tf4
spec:
  workerDeployment: tf4-dispatch
  scalerSecret: pg
```

The scaler counts only `ENQUEUED` rows on `tf4-runs`, matching the Console's
waiting count. It can add replicas (up to 4 in kind), but HPA scale-down is
disabled: an empty waiting queue doesn't mean replicas have no in-flight
work or approval waits.

## Cloud-burst (opt-in, not installed on kind)

Select `transforgegrid-cloud-burst` (`grid-cloud-burst.yaml`) for EKS or
`transforgegrid-cloud-burst-aks` (`grid-cloud-burst-aks.yaml`) for AKS using
`spec.crossplane.compositionRef.name`. Each composition provisions a pool
with 1–20 nodes on an existing cluster, a private PostgreSQL 16 instance,
and a private, encrypted S3 artifacts bucket. The nested KEDA
`TriggerAuthentication` and `ScaledObject` scale an existing dispatch
Deployment to 20 replicas, with automatic scale-down disabled. KEDA scales
pods; configure the platform cluster autoscaler to scale the node pool and
schedule dispatch workers and AgentRun pods on nodes labeled
`tf4.transforge.io/pool=burst`.

`grid-cloud-providers.yaml` pins the official Upbound provider packages.
Supply namespaced AWS and (for AKS) Azure ProviderConfigs with appropriate
permissions; the compositions do not install credentials. For both platforms,
set `spec.cloud.awsProvider`, `awsRegion`, `bucketName` (globally unique),
`postgresName` (unique in the destination), and `postgresAdminSecret`
(a Secret in the Grid namespace with key `password`). Set exactly one of:

- `spec.cloud.eks`: `clusterName`, `nodeRoleArn`, `nodeSubnets`,
  `databaseSubnetGroup`, `databaseSecurityGroups`, and `databaseParameters`
  (a PostgreSQL 16 parameter group enforcing TLS).
- `spec.cloud.aks`: `provider`, `region`, `resourceGroup`, `clusterId`,
  `nodeSubnet`, `databaseSubnet` (delegated to PostgreSQL Flexible Server),
  and `databaseDnsZone` (linked to the worker network). Reserve the pool
  name `tf4burst` on that cluster. The artifact bucket is in AWS even for AKS.

The provider publishes the database admin connection details to
`<postgresName>-db-admin`. The generated `<grid-name>-bindings` ConfigMap
advertises that Secret, the scaler Secret, the S3 bucket, and its region;
it does not contain credentials. Initialize the database and DBOS schema
over TLS, provision separate least-privilege worker/scaler credentials, and
point `TF4_DATABASE_URL` and `spec.scalerSecret` at that database. Grant
the artifact consumers bucket access via their workload identity. The
bucket does not replace cross-node shared storage mounted at `/tf4-runs`.
Cloud resources are retained on Grid deletion; manage their lifecycle explicitly.

The Deployment, shared storage, Kubernetes roles, images, and project
relays/build/promotion prerequisites are operator-managed. Before relying
on domain-graph persistence in the cloud, verify AGE and pgvector support
on the selected managed PostgreSQL service. These manifests do not install
those extensions or configure a cloud deployment's credentials.
