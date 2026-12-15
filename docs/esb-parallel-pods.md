<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Event bus and parallel AgentRun scaling

Every feature is on by default for every project (turbo): the schema defaults are `esb: true`, `sliceScheduler: dag`,
`parityShards: 4`, `batchedRepair`, `buildCache` and `contextManifest`. A feature actually runs only when the worker
advertises its capability variable (see `src/engine/scaling.ts`); those variables are the deployment-level kill switch.
A project opts out of a feature by setting it to `false` (or `prefix`, or `parityShards: 1`) in its `scaling` block.
A run freezes its effective scaling in `receipts/scaling.json` when it starts, so recovery, rewind and later env or project
changes do not alter an in-flight run; a run prepared before that receipt existed keeps every feature off.
PostgreSQL and DBOS stay authoritative; bus events are wake-up hints and an audit stream.

## DAG slice scheduler

`scaling.sliceScheduler: dag` (the default) with `TF4_SCALING_DAG=1` on the worker replaces the adjacent-prefix fan-out in the
legacy draft with a ready set over the whole frozen slice list.

- At the first uncommitted slice that is not covered by the current batch, the scheduler looks ahead
  (4 x limit slices) and selects, in frozen order, every slice with no unit, foreign-key or track dependency in
  either direction against any earlier slice in the window (selected or skipped) and whose citations and related
  files do not overlap an already selected slice by path or directory. The limit is
  `scaling.maxParallelSlices`, never above `limits.maxParallelAgentRuns`.
- The choice is journaled in `enterprise:parallel-set:<n>`; the batch runs in `enterprise:parallel:<n>`.
  Prefix mode keeps `enterprise:parallel-width:<n>`.
- Commits stay in frozen order. A non-head draft is applied only if the candidate moved forward without touching
  any path the draft changed or selected. Otherwise the draft is discarded, the slice runs sequentially, and its
  ledger file records `"discarded": "rebase-conflict"`. A stale draft is never applied.
- Each batch is still a barrier: `BudgetedAgent` runs one batch at a time and reserves the full per-turn token cap
  for every turn before dispatch, exactly as in prefix mode.
- With `scaling.esb` on, each dispatched slice publishes a best-effort `slice.dispatch.domain|ui` hint.

## Scoped slice context

`scaling.contextManifest` with `TF4_SCALING_CONTEXT_MANIFEST=1`:

- Each slice gets `contract/openapi.json`, an OpenAPI 3.1 document listing only the routes the slice owns or
  calls. Entry points record no HTTP method, so path items carry only the recorded client binding.
- Generation and repair turns write `input/context-manifest.json` (paths, sha256, bytes; at most 5000 files and
  256 MiB, no symlinks) and bind its digest to the AgentRun as `spec.contextManifestSha256`, rendered as the pod
  annotation `tf4.transforge.io/context-manifest-sha256` and the env var `TF4_CONTEXT_MANIFEST_SHA256`.
- The codex, claude and fake entry points verify the input directory against that digest before any model call
  and otherwise fail with "Context manifest verification failed.".

## Build reuse

`scaling.buildCache` with `TF4_SCALING_BUILD_CACHE=1` and `TF4_BUILD_CACHE_DIR` on the worker.

- Reuse is content-addressed: the web key is `sha256(["web", web tree, builder image digest, npm catalog digest])` and
  the backend key is `sha256(["backend", backend tree, builder image digest, Maven catalog digest])`. Tree ids come
  from `git rev-parse <sha>:<dir>`. Any difference in inputs is a miss and runs the full build.
- A web hit restores `web/dist` and the recorded `npm ls` JSON before the build starts. The script skips `npm ci`,
  `npm ls` and `npm run build` but still runs the entrypoint check, the web asset path check and the copy into the
  backend resources, and the dependency gate sees the cached tree for the byte-identical lockfile.
- A backend hit restores `target/classes` (without the copied `static` resources) and `target/maven-status`. The script
  touches them so they are newer than the extracted sources, deletes `target/classes/static`, and Maven's incremental
  check then skips unchanged compilation. `mvn dependency:tree` and `mvn package` (and tests when requested) always run.
  Checked against maven-compiler-plugin 3.15.0 on Maven 3.9: identical sources at the same path print "Nothing to
  compile - all classes are up to date"; a changed or removed source, or untouched old mtimes, recompiles everything.
- Only passing builds populate the store, and a failed or oversized capture is ignored. Entries live under
  `$TF4_BUILD_CACHE_DIR/<sha256(project)>/{web,backend}/<key>.tar` with a `.sha256` sidecar that is verified on every
  read; a mismatch deletes the entry. Limits: 200 MB (web), 300 MB (backend), 50 entries per kind and project.
- The image-build receipt records `cache: { web, backend, webKey, backendKey }` with `hit`, `miss` or `off`.
- Image packaging, publishing, signature verification, wiring checks and scans are unchanged.

### Read-only dependency share

With `TF4_VERIFY_BUILD_CACHE_SHARE` and `TF4_VERIFY_BUILD_CACHE_SECRET` set on an AKS worker, the candidate build pod
(only that pod) mounts the Azure Files share read-only at `/cache`. Maven resolves from a pod-local repository with
`-Dmaven.repo.local.tail=/cache/m2/repository` and npm copies `/cache/npm/_cacache` inside the pod. A configured mount
without `/cache/m2/repository` fails the build as "Isolated enterprise build verification was unavailable."; there
is no fallback to the network. Only the operator populates the share, through the existing `maven-cache.mjs` and
`npm-cache.mjs` procedures, using a dedicated storage account so a leaked key exposes nothing else. Rotate the account
key, update `tf4-build-cache-share` in `transforge4`, and new verifier namespaces receive the new copy (Kyverno clones
once at namespace creation, `synchronize: false`).

Operator command shape (placeholders only, never commit the key):

```
kubectl -n transforge4 create secret generic tf4-build-cache-share \
  --from-literal=azurestorageaccountname=<account> --from-literal=azurestorageaccountkey=<key>
kubectl apply -f infra/aks/build-cache.yaml -f infra/aks/build-cache-kyverno.yaml
kubectl -n transforge4 patch deployment worker --patch-file infra/aks/worker-build-cache.patch.yaml
```

## NATS on AKS

1. Mirror the pinned index `nats:2.15.3-linux@sha256:cf783105b65fd68ed9c40fdae8f624f97177c1fc1b705b4939eb25f27df22019`
   into ACR as `transforge4/nats`, scan it with Trivy, and sign it with the TF4 cosign key. Kyverno admits only signed
   TF4 images, and the renderer accepts only `<acr>.azurecr.io/transforge4/nats@sha256:<digest>`.
2. `node infra/aks/nats-keys.mjs <dir>` writes `worker.nk` and `console.nk` (mode 0600) and prints only the public
   keys. Create the Secrets `tf4-nats-worker` and `tf4-nats-console` from those files, then delete the files.
   `node infra/aks/nats-route-secret.mjs <dir>` writes `routes.conf` (mode 0600) with a random route password and prints
   only the file path. Create the Secret `tf4-nats-routes` with key `routes.conf` from it, then delete the file.
3. `node infra/aks/render-nats.mjs <image> <worker public key> <console public key> [routes secret name] | kubectl apply -f -`.
   It renders a 3-node JetStream cluster, a client Service `tf4-nats`, a PodDisruptionBudget and NetworkPolicies.
   Cluster routes on port 6222 are authenticated: `nats.conf` only has `include "../nats-routes/routes.conf"` inside
   `cluster {}`, and the file with the route user, the password and the authenticated route URLs comes from the
   read-only mounted Secret, so no credential is in the ConfigMap or the repository. The server also accepts a bcrypt
   hash (`$2a$`) as the route password while peers send the plaintext; it is not used because the Secret holds the
   plaintext in the route URLs anyway. Rotate by creating a new `routes.conf` and restarting the StatefulSet.
   The worker user may publish `tf4.>`, `$JS.API.>`, `$JS.ACK.>` and inboxes; the console user may only subscribe.
4. Apply `worker-esb.patch.yaml` and `console-esb.patch.yaml`. They enable the bus and the AgentRun watcher, never a
   `TF4_SCALING_*` capability; those are turned on separately.

## Environment reference

| Variable | Meaning |
| --- | --- |
| `TF4_ESB` | `nats` or `memory` enables the bus; anything else disables it. |
| `TF4_ESB_SUBJECT_PREFIX` | Subject prefix, default `tf4`. |
| `TF4_ESB_RECONCILE_MS` | Re-read interval with a bus, 1000-60000, default 5000. |
| `TF4_ESB_AGENTRUN_WATCH` | `1` runs the AgentRun watcher in the worker. |
| `TF4_NATS_URL` | `nats://` or `tls://` URL without credentials. |
| `TF4_NATS_CREDS_FILE`, `TF4_NATS_NKEY_SEED_FILE` | Exactly one is required off loopback; seeds must not be world-readable. |
| `TF4_NATS_CA_FILE` | Optional TLS CA bundle. |
| `TF4_NATS_REPLICAS` | JetStream stream replicas, 1-5. |
| `TF4_NATS_LISTEN_ONLY` | `1` connects without JetStream (console). |
| `TF4_SCALING_DAG`, `_PARITY_SHARDS`, `_BATCHED_REPAIR`, `_BUILD_CACHE`, `_CONTEXT_MANIFEST` | Worker capabilities and kill switches; a feature runs unless its capability is unset or the project's `scaling` block opts out. |
| `TF4_BUILD_CACHE_DIR` | Absolute directory of the content-addressed store. |
| `TF4_VERIFY_BUILD_CACHE_SHARE`, `TF4_VERIFY_BUILD_CACHE_SECRET` | Azure Files share and Secret names for the read-only dependency mount. |

## Composition rollout

Update the AgentRun XRD before any worker sends `contextManifestSha256`. Re-apply the AgentRun workspace composition
without `--force-conflicts`; that flag drops the model-proxy and Git egress patch. If it happens, restore it with
`TF4_CODEX_MODEL_HOSTS=<model host> node infra/aks/render-git-egress-proxy.mjs agent transforge4 agentrun-aks-workspace`
and apply the resulting JSON patch. The pod env entries for the display and form credentials moved from indices 2-4
to 3-5, so re-render and re-apply the workspace composition as a whole.

## Offline manifest validation

```
schemas="-schema-location default -schema-location https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json"
kubeconform -strict -summary -kubernetes-version 1.33.0 $schemas infra/aks/nats.yaml infra/aks/build-cache.yaml \
  infra/aks/build-cache-kyverno.yaml infra/crossplane/xrd.yaml infra/crossplane/composition.yaml
node infra/aks/render-nats.mjs <image> <worker key> <console key> | kubeconform -strict -summary -kubernetes-version 1.33.0 $schemas
node infra/aks/render-agent-workspaces.mjs <runtime image> | kubeconform -strict -summary -kubernetes-version 1.33.0 $schemas
```

The `*.patch.yaml` files are partial objects. Merge each into the matching Deployment from `infra/aks/runtime.yaml`
(`kustomize build` or a strategic merge) and validate the merged result.

## Sharded runtime parity

`scaling.parityShards: N` (default 4, up to 16) with `TF4_SCALING_PARITY_SHARDS=1`. The shard count is clamped to the number
of distinct route groups, so fewer screens start fewer browser pods and one group uses one pod.

- A screen's route group is the first segment of its target path (query stripped, `/` is `root`, restricted to
  `[a-z0-9-]`, at most 80 characters). Groups are packed greedily into `min(N, groups)` shards by screen count; ties are
  broken by group name, so the partition is deterministic.
- Shard 0 keeps the browser job `runtime-browser`; the others are `runtime-browser-<k>` with the same image, options,
  deadline and a connection policy to the candidate job. API and mutation cases always use shard 0.
- Only target captures run in parallel, one in flight per shard pod. Legacy captures go through the single
  authenticated legacy session and are serialized with a promise-chain queue.
- Sharding or `batchedRepair` switches the screen phase to collect-all: every screen is captured and scored, and any
  failure throws one `ParityMismatchError` that names the count and the first five screen ids and carries every diff in
  manifest order. A capture or scoring error that is not a mismatch still aborts the round.
- Strictness is unchanged. API and database checks and signing run only after every screen passed, and the screen
  evidence digest is computed over the screens in manifest order regardless of which shard finished first. The signing
  payloads of the sharded and the sequential path are byte-identical for the same captures (see
  `tests/parity-shards.test.ts`).
- Failures write `inventory/parity-diff/<screen>.json` per screen as before and
  `inventory/parity-diff/aggregate-<candidateSha>.json`:
  `{ version: 1, candidateSha, groups: [{ routeGroup, screens, diffSha256 }] }`, sorted by route group.
- With `scaling.esb`, each shard publishes one best-effort `parity.diff` per route group when it finishes.

## Batched repair

`scaling.batchedRepair` with `TF4_SCALING_BATCHED_REPAIR=1`. After a failed verify round the legacy draft runs one
file-scoped turn per route group in a single `runBatch` instead of one repair turn, but only when all of these hold,
otherwise today's single repair turn runs unchanged:

- the batch eligibility of slice generation (no replay, live recovery, recorded revision, checkpoint waves, adaptive
  budget or takeover fence; `runBatch` and `batchCapacity` exist; the parallel limit is above 1);
- the verdict is patchable, has no compilation errors, and every diagnostic is a runtime parity diagnostic;
- `aggregate-<HEAD sha>.json` exists with at least two route groups;
- every failing screen id is a screen entry point, and the groups' file sets (screen file, required API files, and the
  Java and API files of the actions behind those routes) do not overlap by path or directory;
- the batch capacity is at least 2. Groups beyond the capacity are merged into the last member's turn, which cannot
  overlap because the sets are disjoint.

The plan is journaled in `enterprise:patch-plan:<round>` and the turns run in `enterprise:patch-batch:<round>` with
labels `enterprise-patch-<round>-group-<n>`. Each turn can only write its group's files; a write outside them fails the
batch. Results are committed in route group order with the same checks as a single repair. With `scaling.esb`, one
`repair.dispatch` is published per group.

## Rollout guide

Do the steps in order and observe between them. Nothing changes until step 6.

1. Merge with every flag off. The defaults reproduce today's behaviour, step names and files.
2. Mirror, scan and sign the NATS image, then render and apply NATS and its network policies (see "NATS on AKS"),
   including the keys and the `tf4-nats-worker`, `tf4-nats-console` and `tf4-nats-routes` Secrets.
3. Apply `worker-esb.patch.yaml` and `console-esb.patch.yaml` (`TF4_ESB=nats`, the AgentRun watcher). Waits now wake on
   events and reconcile every `TF4_ESB_RECONCILE_MS`; if the bus is down they poll as before. Observe for a few runs.
4. Update the AgentRun XRD first, then the workspace composition, without `--force-conflicts`, and restore the egress
   patch (see "Composition rollout"). Rebuild and sign the agent images that carry the context manifest verifier.
5. Apply the build cache share, PV, Kyverno policy and `worker-build-cache.patch.yaml`.
6. Enable capabilities on the worker (`TF4_SCALING_*`), raise `limits.maxParallelAgentRuns` in
   `TF4_EXECUTION_POLICY` (at most 32) and the cluster admission `agent_cap` to match.
7. Every project now runs with these features once the capabilities are on. To opt a project out, set the feature in
   `projects/<name>.yaml`; the block below lists the defaults:

   ```yaml
   scaling:
     esb: true
     sliceScheduler: dag
     maxParallelSlices: 8
     parityShards: 4
     batchedRepair: true
     buildCache: true
     contextManifest: true
   ```

8. Roll back by opting the project out in its `scaling` block or unsetting the capability variable (runs already started keep
   the scaling in their `receipts/scaling.json`). A bus outage needs no
   action: every wait falls back to polling and the database stays authoritative.

| Project key | Worker capability | Effect | Default |
| --- | --- | --- | --- |
| `scaling.esb` | `TF4_ESB=nats` or `memory` | Publishes dispatch, done, verify, parity and repair hints | on |
| `scaling.sliceScheduler: dag` | `TF4_SCALING_DAG=1` | Fans out non-adjacent independent slices | `dag` |
| `scaling.maxParallelSlices` | `limits.maxParallelAgentRuns` | Caps a batch at the smaller of the two | policy limit |
| `scaling.parityShards` | `TF4_SCALING_PARITY_SHARDS=1` | Splits target screen captures across browser pods | 4 |
| `scaling.batchedRepair` | `TF4_SCALING_BATCHED_REPAIR=1` | Repairs failing route groups in one batch | on |
| `scaling.buildCache` | `TF4_SCALING_BUILD_CACHE=1` and `TF4_BUILD_CACHE_DIR` | Reuses build outputs for identical inputs | on |
| `scaling.contextManifest` | `TF4_SCALING_CONTEXT_MANIFEST=1` | Scoped OpenAPI and a digest-verified input manifest | on |
