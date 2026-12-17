<!-- Documents opt-in AKS worker source access and verifier authorization. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# AKS worker source and verifier access

Apply `infra/aks/worker-verifier-access.yaml` before
`infra/aks/worker-verifier-provisioning.yaml` so the Kyverno background
controller has its aggregate permissions. Confirm the admission policy is
active and has no type-check warnings before applying
`infra/aks/worker-verifier-lifecycle-binding.yaml`. The worker's cluster
grant is limited to getting, creating, and deleting namespaces. Admission
requires the generated namespace name, verifier label, and restricted Pod
Security for creation or deletion. Kyverno grants the named worker
RoleBinding inside each new restricted verifier namespace. The worker
waits for the binding before creating namespaced resources.

AKS verifier jobs use that namespace-local role directly. Local kind
verification still uses its Crossplane provider, and conversion AgentRuns
continue to use Crossplane on both platforms.

The worker rollout also installs the Kyverno legacy-browser exec policy.
Crossplane still creates the AgentRun Job, but the Job controller assigns
the Pod name at creation, so it cannot be named in the composition's Role
in advance. Kyverno generates a Role and RoleBinding for the actual legacy
browser Job Pod in `transforge4`, using only that Pod name in
`resourceNames`. Kubernetes garbage-collects both when the Pod is deleted
by AgentRun cleanup or Job expiry. The worker cannot create or bind roles
and the browser controller remains inaccessible over Pod ingress.

Stage a self-contained Git bundle whose `HEAD` is the configured source
commit. Run `git bundle verify` in an empty repository and record the
source URL, commit, and SHA-256 in a receipt. Store both on the runs claim
under `sources/`, naming the bundle `<sha256>.bundle`. Apply
`infra/aks/worker-source-bundle.patch.yaml` to mount the directory at
`/tf4-runs/sources` read-only. In the operator-managed project definition, keep
`source.repo` and `source.commit` and set `source.bundleSha256` from the
receipt. The worker checks the bytes and commit before preparing the
checkout, without using source credentials or falling back to the network.

Before launch, use the worker identity to confirm the approved source ref
is readable, namespace admission rejects an unlabelled create and an
unrelated delete, the RoleBinding is generated, and workload reads are
denied in unrelated namespaces. Do not grant cluster-wide workload reads.
