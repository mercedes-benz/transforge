<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Crossplane tenant workers

## Conversion form sign-in

Install the current AgentRun XRD, workspace composition and browser image before
enabling this profile. Use a namespace-local `tf4-legacy-form-*` Secret with only
the `username` and `password` keys. For Key Vault use the versioned reference
and synchronize it to that same namespace and Secret; do not grant the worker
vault access. If using tenant admission, include the resulting Secret in the
tenant's approved AgentRun Secret list.

On both Console and worker, add an operator-managed binding to
`TF4_TWIN_FORM_BINDINGS` with `driver: conversion-browser`, the project ID in
`project`, the exact protected HTTPS baseline in `url`, the reviewed login
path in `formPath`, and the namespace and Secret in `namespace` and
`secretName`. A Key Vault binding additionally needs `keyVaultSecret`.

In the conversion launcher select **Form**, enter the reference and a
session-ready selector, and supply `sessionForm.path` and
`parityReadOnlyPaths` in the project YAML. The protected baseline must be in
that reviewed list. Standard URL-encoded forms are supported; the field names
default to `email` and `password` and can be overridden via
`sessionForm.usernameField` and `sessionForm.passwordField`. The login form
must POST to its approved path. Confirm the ready browser in Console before
continuing. Remote publication still requires all downstream parity evidence.
## Tenant worker provisioning

Keep existing workers and their run directories in place during rollout. Provision new tenants into new `tf4-tenant-*` namespaces, with one dispatcher service account and one AgentRun composition per namespace. The Console and CLI still use Crossplane for all agent and browser turns.

Render with `node infra/crossplane/tenant.mjs < tenant-config.json`. Provide `namespace`, `worker`, `provider` (`provider-kubernetes` or `tf4-verifier-kubernetes`), `composition`, `images`, `secrets` (names only), and `local`. Before enabling a dispatcher, apply the generated resources, confirm that Kyverno is enforcing the namespaced policy, and confirm the CNI enforces NetworkPolicy. All network traffic is denied by default; add only explicitly approved destination and port exceptions.

- Local provisioning accepts only the credential-free fake runtime. The local composition uses a namespace subdirectory of the kind workspace mount. Point the dispatcher at that namespace's host subdirectory, not the common mount root.
- In Azure, use the existing isolated workspace renderer with a distinct claim, namespace, and composition name; use the same composition name in the tenant settings. Keep the existing image and isolated worker policies. Provision separate run storage and a separate DBOS database/role for each worker.
- Set `TF4_AGENT_NAMESPACE` and `TF4_AGENT_COMPOSITION` on each worker. Enroll its namespace and database inventory in the existing cluster-admission configuration. The existing shared cap polls AgentRuns across enrolled namespaces: pass the trusted dispatcher identities that perform those checks as `admissionReaders` (entries with `namespace` and `worker`) in each new namespace. Grant the new dispatcher the same list-only access in any already enrolled namespace. This exception allows inventory reads, not cross-namespace dispatch, Secret access, or workload networking. Do not repoint a worker with active runs.
- Run each tenant Console with the same `TF4_AGENT_NAMESPACE` and database as its tenant worker. Blob and S3 artifact keys are scoped to that namespace, and tenant stores reject pointers with another namespace or an unscoped prefix. Restrict the backing storage identity to the tenant (for example, use a separate container or bucket and identity per tenant). Leave historical runs on the original unscoped deployment.

Run the opt-in local network, quota, and RBAC conformance test with `TF4_KIND=1 node --import tsx --test tests/tenant-kind.test.ts` against the Calico-backed `kind-tf4-verify` cluster.

For a scoped Console, set `TF4_CONSOLE_PROJECT_GRANTS` to a JSON array of entries such as `{"mode":"gateway","subject":"operator@example.test","projects":["project-a"]}`. Match the authenticated subject (not its display name), use project definition file IDs, and install grants before routing tenant traffic to the Console. Roles are still required; administrators do not bypass project grants. Durable workflow inputs and queued records determine run ownership; explicitly configured profile history can assign otherwise unowned archived evidence. Without this setting, existing single-scope Console authorization is unchanged.

Add a `namespace` to each tenant's `TF4_TWIN_FORM_BINDINGS` entry. The project, driver, URL, Secret name, and executing namespace must match. Credential values stay in namespace-local Kubernetes Secrets.

For Azure-backed form credentials, register a versioned HTTPS Key Vault secret
identifier as `legacyAuth.keyVaultSecret`. Provision synchronization of that exact
version into a Kubernetes Secret in the tenant namespace. Include both
`keyVaultSecret` and the synchronized `secretName` in the operator-managed binding.
The browser receives only the bound local Secret name; TransForge does not
fetch the Key Vault value or provision the synchronization.

New tenant launches check the applied `tenant` quota and LimitRange,
`tenant-deny` NetworkPolicy, and the ready, enforcing `tenant-agentrun`
Kyverno policy before queuing. On AKS, the tenant also needs a ready
namespace-local `tf4-verify-images` Kyverno policy with required signature
and digest verification in Enforce mode; the shared audit policy is not a
substitute. Give the Console identity only the same named-resource read
permissions as the dispatcher for these checks, not its mutation permissions.
This check does not replace operator testing of signature enforcement and
the CNI in the provisioned cluster.

### Local signature rejection conformance

The live test exercises the same legacy `kyverno.io/v1` Policy API as the
tenant and AKS manifests. Use a disposable `kind-tf4` cluster. Kyverno 1.20
removed enforcement of this API; the conformance fixture uses 1.19.2.

```sh
curl -fL https://kyverno.github.io/kyverno/kyverno-3.9.2.tgz -o kyverno-3.9.2.tgz
printf '%s  %s\n' f6fe7184544d5e2ee33a77808c09e67aa603ce6560cc197038fde31d727c861e kyverno-3.9.2.tgz | sha256sum -c - &&
  helm --kube-context kind-tf4 upgrade --install kyverno ./kyverno-3.9.2.tgz \
    --namespace kyverno --create-namespace --wait
TF4_KIND=1 TF4_KIND_KYVERNO=1 node --import tsx --test tests/kyverno-signature-kind.test.ts
```

The test checks that the same digest-pinned Pod is admitted before installing
its namespace policy, then rejected for signature verification after the policy
is ready. It uses an ephemeral local test key and removes the test namespace.

### Tenant catalog migration rehearsal

The catalog migration is not yet wired into Console launch. To rehearse its
schema, use a fresh local database and run `tests/tenant-catalog.test.ts`
through the normal test suite. The migration account owns the tables.
The runtime account needs only the catalog reads and writes, not schema changes.
Rollback refuses to drop either table while catalog rows remain.
