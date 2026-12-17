<!-- Documents the AKS candidate verifier. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# AKS candidate verification

Kind remains the default. To opt the enterprise candidate build and deployment
verifier into AKS, configure these values for the worker or CLI:

| Setting | Value |
| --- | --- |
| `TF4_VERIFY_AKS_CONTEXT` | The approved AKS verification context, not `kind-tf4-verify`. |
| `TF4_VERIFY_KUBECONFIG` | An absolute kubeconfig path containing that context. |
| `TF4_VERIFY_ACR_HOST` | The ACR hostname, without a scheme or repository path. |
| `TF4_VERIFY_COSIGN_PUBLIC_KEY` | An absolute path to the approved Cosign public key. |
| `TF4_VERIFY_POSTGRES_IMAGE` | Qualified digest in the configured ACR's `transforge4/verifier-postgres` repository. |
| `TF4_VERIFY_FLYWAY_IMAGE` | Qualified digest in the configured ACR's `transforge4/verifier-flyway` repository. |
| `TF4_VERIFY_BROWSER_IMAGE` | Qualified digest in the configured ACR's `transforge4/agent-controller-browser` repository. |

Pass all three image references together to `infra/aks/deploy.sh worker` to
enable installation on the worker, or omit all three for build-only operation.
Provide full `<registry>/transforge4/<repository>@sha256:<digest>` references,
not tags. Scan each exact digest for vulnerabilities and secrets, sign it
through the TF4 signing window, and independently verify it before rollout.
Check PostgreSQL initialization and Flyway migration under the verifier's
non-root UID/GID 10001 and read-only root filesystem.

The AKS runtime image builds pinned `regctl` and `cosign` binaries alongside
`kubectl`. Give the worker's
registry identity permission to push to `transforge4/verified-candidate` and
read the images and signatures used by verification. Separately, verify that
nodes on the AKS `agents` pool can pull those images: the worker's registry
push credentials are not passed to the Jobs.

`regctl` publishes with the candidate push credential (`REGCTL_CONFIG`), while
`cosign` reads signatures with the verifier pull credential (`DOCKER_CONFIG` →
`tf4-verifier-image-pull`). That pull token's scope map must include
`content/read` and `metadata/read` on `transforge4/verified-candidate` before
deployment verification. The run page's blocked reason distinguishes
registry-unauthorized from signature-missing.

On AKS with Kyverno 1.18, create the `transforge4/tf4-verifier-image-pull`
dockerconfigjson Secret using a separate pull-only token with
`content/read` and `metadata/read` on the exact configured repositories.
For source-only conversion these are `transforge4/verifier-builder` and
`transforge4/agent-verify-packager`. Before enabling deployment or replay,
qualify the configured PostgreSQL, Flyway, and browser images and add only
their repositories and `transforge4/verified-candidate` as needed.

For reviewed legacy database baselines, the AKS worker reads sanitized seed
exports from `TF4_VERIFY_SEED_DIR` (`/tf4-runs/seed-exports`, on the `runs` PVC).
Provision the directory and stage only approved, sanitized exports there.
Submit the file path relative to that directory and the SHA-256 of the exact
file in the operator review. Do not stage database credentials or raw snapshots.

For source-only conversion with a generated seed assumption, set
`TF4_NFR_SEED_IMAGE` on the worker to a signed, qualified PostgreSQL image
digest with the non-root PostgreSQL account at UID/GID 999. Permit the worker
to verify that image's signature and include its repository in the verifier
pull token. The seed Job has no Service or TCP listener; the worker loads the
generated schema over the pod's Unix socket through namespace-local exec.
The run cleans up its deterministic verifier namespace; the Job has a bounded
lifetime even if the run stops before cleanup. Local and kind continue using
the Compose adapter.
Apply `infra/aks/worker-verifier-image-pull.yaml` first, then
`infra/aks/worker-verifier-image-pull-generation.yaml`. The generation policy
clones the pull Secret only when a restricted verifier namespace is created; the
admission policy adds its reference to their default ServiceAccounts.
Verify on a fresh namespace with `imagePullPolicy: Always`, without manually
copying Secrets or setting Job pull credentials. Rotate the source Secret
before its token expires. Only newly created namespaces receive the rotated
credential; keep the previous credential valid until existing verifications
finish. Deleted clones are not repaired. Never reuse the candidate push token.

For an isolated Console and worker, stage the approved private project
definitions in a ConfigMap in the runtime namespace, with one `<project-id>.yaml`
key per project and no other keys. With both deployments idle, run
`TF4_PROJECT_CONFIGMAP=<approved-configmap> bash infra/aks/deploy.sh project-config`
using the same AKS environment and acknowledgement as the worker rollout.
This mounts each key as a read-only regular file under `TF4_PROJECTS_DIR` on
both deployments; whole ConfigMap directory mounts expose symlinks that the
catalog does not accept. Run this again after ConfigMap updates, since
`subPath` mounts do not refresh in a running pod.

The AKS Console uses `TF4_CONSOLE_QUEUE_ONLY=1` and needs no Kubernetes
credentials for launch. Set `TF4_WORKER_VERSION` on the Console to match the
dedicated worker when pinning workflow dispatch to a specific runtime version.
Crossplane preflight runs as a durable step in the dedicated worker after it
claims a Console-submitted run; a failure appears on the run page.
Set `TF4_AGENT_WORKSPACE=ephemeral`, `TF4_AGENT_NAMESPACE` and the renderer's
separate `TF4_AGENT_COMPOSITION` name on both processes. Configure the
`TF4_AKS_IMAGE_CODEX`, `TF4_AKS_IMAGE_CONTROLLER_BROWSER` and
`TF4_AKS_IMAGE_VNC` digests for their local image references. On the worker,
set `TF4_AKS_IMAGE_EMBEDDING` to the qualified embedding image digest when
using a model-backed domain graph. If embeddings use a separate provider path,
set `TF4_EMBEDDING_BASE_URL` on `tf4-llm` (an HTTPS base without query or fragment).
The embedding agent appends `/embeddings` and uses the existing bearer credential;
other agents continue to use `CODEX_BASE_URL`. Its transfer directory uses the writable
`TF4_RUNS_DIR` mount shared with AgentRuns. Verify the
display through an isolated credential-free browser fixture before launch;
image configuration alone does not prove that the registry pull, sidecars or
websocket proxy work.

For Codex in the default AKS workspace, configure approved model hostnames
through the [hostname-allowlisted egress proxy](../infra/aks/git-egress-proxy/README.md).

For model-backed embeddings, render the namespace-local policy from the
operator-approved Codex model-egress policy in the same namespace:

```sh
kubectl -n "$agent_namespace" get networkpolicy "$approved_codex_policy" -o json |
  node infra/aks/render-embedding-egress.mjs
```

Review and apply the rendered policy through the normal deployment process.
It selects only embedding pods and copies the approved host CIDRs and TCP/443
exactly. Re-render it when the approved destinations change.

Install the [worker verifier access policies](aks-worker-source-verifier.md).
The AKS verifier creates a restricted temporary namespace, waits for Kyverno
to grant its worker the namespace-local permissions, and configures
default-deny networking before creating Jobs. The AKS Jobs select the `agents` pool and tolerate
`workload=tf4-agents:NoSchedule`. Prove network policy enforcement on the
target cluster before running a candidate.

## Live NFR probes

Full and deferred parity use the locked rule verifier names to select probes
from the project's optional `liveNfr` configuration. The source-only phase
does not run these probes. The configured, pinned browser verifier image
(`TF4_VERIFY_BROWSER_IMAGE` or the Console verifier's `browser` field) runs
the probes against only the candidate whose image the deployment step observed.

- `liveNfr.roleMatrix` declares `identityPath`, `roles` (each with `id`
  and `tokenEnv`), `screens` (each with `id`, `path`, `selector` and
  optional reviewed GET `reads`), and `cells` (each with `role`, `screen`
  and `allowed`). Inject distinct, synthetic fixture credentials via
  worker Secret-backed `TF4_NFR_ROLE_*` variables. The candidate identity
  endpoint must return HTTP 200 with a JSON `role` that matches the
  fixture identity. Each screen must have both allowed and denied cells.
- `liveNfr.shiftJis` declares distinct `encodePath` and `decodePath`
  endpoints. The encoder accepts UTF-8 text and returns Shift-JIS bytes;
  the decoder accepts `application/octet-stream` and returns UTF-8 bytes.
  Both use POST and must return HTTP 200. The verifier compares both
  directions against independent fixed vectors, including non-ASCII bytes.

Probe results are recorded with the run ID, candidate commit, observed
image digest and selected plan hash in the deployment receipt. Missing
or mismatched evidence fails the NFR verdict. Library bans, twin readiness
and the existing parity and promotion gates remain independent.

Configure the builder, packager, and deployment helper images by immutable,
approved ACR digest. Maven mirror and offline cache requirements still apply;
see [the Console guide](console.md#egress-isolation). The build publishes the
candidate to ACR and checks that ACR reports the expected digest. Publication
does **not** sign the candidate. Before deployment verification can start its
Job, scan and sign that exact digest through the approved release process.
The verifier checks the Cosign signature before creating each AKS Job. Do not
mount a signing key on the worker or relax admission to run an unsigned image.
The deployment verifier checks the candidate signature before starting its
fixture jobs. If signature verification fails, the deployment verdict records
the failing image by digest and the conversion stops without spending a repair
turn. Check the worker's registry read permissions and qualify the recorded
digest using the approved signing window. A successful image build alone is
not a deployment receipt, and parity cannot run until deployment passes.

### Signing window

Before changing the shared signing token or its scope, granting Key Vault
access, or creating signer resources, acquire the `tf4-signing-window` Lease
in the runtime namespace. Use a unique holder identity per invocation, UTC
`acquireTime` and `renewTime`, and `leaseDurationSeconds: 1800`. If the Lease
does not exist, acquire it by creating it. If it exists with no holder, use
the current `metadata.resourceVersion` in a replacement so only one caller
can acquire it. On conflict, re-read the Lease rather than proceeding.

If another invocation holds the Lease, wait and retry. An expired Lease is
not proof that its Azure grants or signer resources were torn down. Do not
take over or clean up another invocation's window; coordinate recovery with
its owner. Renew the Lease with a resource-version check during long
operations and confirm ownership before entering or tearing down the window.

Keep the Lease held until the invocation has disabled the temporary token,
restored its original scope, revoked its Key Vault grant, and removed its
temporary resources. Clear the holder with a resource-version check only
after confirming teardown succeeded. If teardown is incomplete or ownership
is uncertain, stop and escalate; do not release the Lease.
