<!-- Documents the opt-in Kubernetes release contract for twin gates. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Kubernetes twin gates

The Docker/kind path remains the default. For a dedicated in-cluster worker,
set `TF4_TWIN_GATE_EXECUTOR=kubernetes` and `TF4_AGENT_WORKSPACE=ephemeral`.
Keep deployment values in the operations overlay: namespace, worker
ServiceAccount, isolated database, runs PVC, AgentRun composition, target
Deployment, signed image digests and Secret names. Do not enable the gate
executor on the existing worker.

Before starting the isolated worker, render and apply the identity-scoped
Kyverno and RBAC resources with `node infra/aks/render-twin-admission.mjs`.
It reads an operator-supplied JSON object from stdin with `namespace`,
`worker`, `workload`, `claim`, `composition`, `deployment`, `images`, `secrets`
and `pullSecrets`. The arrays contain references, never credentials.
Install the corresponding isolated AgentRun composition and updated XRD before
starting the worker. The admission policy constrains the worker's direct Jobs
and release Deployment and also binds its AgentRuns to the isolated
composition. It complements, rather than replaces, the cluster's restricted
Pod Security and enforced signature verification.

- `TF4_AGENT_NAMESPACE`, `TF4_AGENT_COMPOSITION`, and `TF4_TWIN_RUNS_CLAIM`
  must match the overlay. Mount the isolated claim at the worker's runs root.
- Set `TF4_AGENT_MODEL_SECRET` on the isolated worker to its approved model
  Secret name, and allow that name in admission. Without it, OpenAI-backed
  AgentRuns retain the `tf4-llm` default. A caller's explicit Secret takes
  precedence, so a browser fixture can still supply its own credentials.
- Set `TF4_TWIN_GATE_IMAGE` to the digest of a signed builder with Node/npm,
  Java/Maven and standard shell utilities. Set `TF4_TWIN_GATE_NODE_LABEL` and
  `TF4_TWIN_GATE_POOL` to the agents node selector key/value,
  `TF4_TWIN_GATE_TAINT` to the workload taint value, and
  `TF4_TWIN_PULL_SECRET` to the approved image-pull Secret reference. Set
  `TF4_TWIN_WORKLOAD_SA` to the tokenless `workload` ServiceAccount.
- Optionally set `TF4_TWIN_NPM_REGISTRY` and `TF4_TWIN_MAVEN_MIRROR` to
  credential-free dependency sources for build Jobs. If unset, npm and Maven
  keep their default registry and repository configuration.
- Supply namespace network policies for gate-to-fixture traffic, the worker
  and browser reaching the staging Pod, and the approved dependency mirrors
  or repositories. Keep databases and the target internal. Release and gate
  pods use the tokenless workload ServiceAccount; the worker alone has the
  scoped API permissions.

Schema salvage uses the twin playbook's `salvage.job` declaration on Kubernetes:
`image` is a digest-pinned toolchain, and `command` is its full argv (overriding
the image entrypoint). Only operators should edit playbooks. Approve the exact
signed image in the isolated worker's Job admission allowlist before enabling
salvage for that playbook. The Job sees a copy of the pinned schema source under
`/workspace/source` and must write `/workspace/schema-graph.json` with
`nodes` (each with `id`, `kind`, `name`, optional `source`) and `links`
(each with `from`, `to`, `label`). The worker validates this file, retains the
parsed graph as run evidence, and removes the scratch workspace. Local
execution continues to use the existing `salvage.liquibase` entry.

The optional Liquibase toolchain recipe is `images/schema-salvage/Dockerfile`.
For that image the argv is
`["node", "--import", "/app/node_modules/tsx/dist/loader.mjs", "/app/images/schema-salvage/liquibase.mjs", "<entry>"]`,
using an absolute loader path because the Job starts in `/workspace`.
`<entry>` is relative to the copied schema source. Do not use an unsigned
image or a tag as a placeholder for the approved digest.

Compilation runs Maven and npm on disposable POSIX scratch and exports only
the web build needed by packaging. Staging packages the checked-out commit,
verifies the JAR digest at startup, and runs the same API, row, role and
browser gates. Each stage uses a disposable PostgreSQL Job, an application
Job, and a separate synthetic baseline and identity provider supplied by the
overlay. The browser uses a preprovisioned synthetic clinician Secret rather
than granting the worker Secret write access. Configure the issuer and legacy
origin so both the browser Pod and the worker can reach them; configure the
synthetic client to permit the loopback callback used by the relay.

Promotion checks the staged commit and JAR digest in a separate Job, then
patches only the named isolated Deployment. Set `TF4_TWIN_RELEASE_DEPLOYMENT`
and `TF4_TWIN_RELEASE_HEALTH_URL` (the dedicated internal Service's health
endpoint). Bootstrap a healthy single-replica Deployment with a pinned Java
runtime image, the tokenless workload ServiceAccount, a writable `/tmp`,
an HTTP readiness probe, and the isolated claim mounted read-only as
`artifact` at `/workspace`. The previous release and its artifact must be
retained. Use an isolated, already provisioned database and only rollback-
compatible migrations; this adapter rolls back the Deployment, not database
state. The Deployment starts a private copy only after verifying its exact
SHA-256. Promotion is recorded only after the updated replica is available,
ready, and the internal health check succeeds. A failed promotion restores
the preceding template and verifies its readiness and health again.
