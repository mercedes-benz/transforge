<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Import additions to the offline Maven catalog

Use this opt-in operator procedure for an existing AKS Maven cache backed by a
dedicated PVC with a `repository/` directory. The verifier and worker mounts
stay read-only; do not grant the runtime identity PVC write or Job creation
rights for this workflow. Use an idle maintenance window: the writer serializes
other imports, but readers do not participate in the lock.

## Audit and approve

Resolve the pinned dependency graph against the approved HTTPS mirror in a
disposable Maven repository. Stage only missing Maven-layout JARs and POMs
(optional per-version `_remote.repositories` files are checked but not copied).
Use a checksum manifest outside the delta directory, with one line per file
in `sha256sum` format, relative to the delta root. Keep dependency and build
tool closures separate: don't import unrelated build-time artifacts. Compare
the staged delta with a read-only snapshot of the current cache; don't change
the bytes of existing coordinates.

An operator records license evidence for each exact `groupId:artifactId:version`
in a separate JSON array, for example:

```json
[{"coordinate":"org.example:example:1.2.3","license":"Apache-2.0","evidence":"Reviewed the upstream POM and Apache-2.0 notice in the JAR."}]
```

Review inherited or dual licenses explicitly. The importer checks coverage,
the evidence and permissible license IDs; it does not infer a legal conclusion
from POM text. Review prerelease transitives explicitly even if Maven selected
them via a pinned BOM. Run your normal supply-chain approval checks on the
complete resolved graph, not just on files missing from this cache.

```sh
node infra/aks/maven-cache.mjs audit "$DELTA" "$MANIFEST" "$MANIFEST_SHA" \
  "$LICENSE_REVIEW" "$LICENSE_SHA" "$APPROVED_HTTPS_MIRROR" > "$RECEIPT"
```

Audit compares every artifact byte with the approved mirror and queries OSV
for every delta coordinate (including POM-only entries). Findings, incomplete
responses and mismatches fail closed. An authorized reviewer approves the
exact receipt SHA-256 after inspecting its evidence. Keep the receipt,
license review, input hashes and offline-proof output in the change record.
The writer refuses receipts older than 24 hours; re-audit and reapprove if
that window expires.
The digest is not a signature or privilege: only the approved operator may
create Jobs, stage files, or supply the reviewed digest to the writer.

## Publish and prove

Use the existing TF4 namespace, dedicated Maven PVC and a scanned, signed,
independently verified TF4 runtime image pinned by digest. Verify admission is
enforcing. Confirm that only namespace DNS may reach the writer from its
egress allow policies, and that the
worker uses the intended claim and mounts it read-only. Set `KUBE_CONTEXT`,
`NAMESPACE`, `JOB`, `CACHE_CLAIM`, `SIGNED_RUNTIME_IMAGE`, `SCRIPT_CONFIGMAP`
(all names unique for this import where applicable) and `APPROVED_RECEIPT_SHA`.
For an authorized operator shell, where `DELTA`, `MANIFEST` and `RECEIPT`
are the unchanged reviewed paths:

```sh
k() { kubectl --context "$KUBE_CONTEXT" --namespace "$NAMESPACE" "$@"; }
k create configmap "$SCRIPT_CONFIGMAP" --from-file=maven-cache.mjs=infra/aks/maven-cache.mjs \
  --dry-run=client -o json | jq '.immutable = true' | k create -f -
node infra/aks/render-maven-cache-import.mjs "$JOB" "$SIGNED_RUNTIME_IMAGE" \
  "$CACHE_CLAIM" "$SCRIPT_CONFIGMAP" "$APPROVED_RECEIPT_SHA" > job.json
k create --dry-run=server -f job.json
k create -f job.json
k wait --for=condition=Ready pod -l "job-name=$JOB" --timeout=120s
k cp "$DELTA" "$(k get pod -l "job-name=$JOB" -o jsonpath='{.items[0].metadata.name}'):/work/delta"
k exec -i "job/$JOB" -- tee /work/manifest < "$MANIFEST" > /dev/null
k exec -i "job/$JOB" -- tee /work/receipt < "$RECEIPT" > /dev/null
k exec "job/$JOB" -- touch /work/ready
k wait --for=condition=complete "job/$JOB" --timeout=120s
k logs "job/$JOB"
```

The writer has no pod token, needs no network and has no host mount. Its
policy grants no egress; namespace-wide DNS policy may still apply. It preflights every
collision, refuses to overwrite different artifact bytes, and merges Maven
tracking entries for `central-mirror`. An interrupted import is not a
completed import: keep readers idle, inspect the Job and lock, and rerun the
same approved receipt after operator cleanup of any stale lock. Identical
artifacts on retry are allowed. Record the completion receipt before deleting
the temporary Job, ConfigMap and NetworkPolicy.

Use the signed verifier builder in an isolated AKS Job without mirror egress and with the
cache mounted read-only. Copy the cache to disposable storage and resolve the
reviewed POM using the same offline mirror ID (`central-mirror`) and goal as
the application verifier:

```sh
mvn -B -o -Dmaven.repo.local=/work/repository -s /work/settings.xml \
  org.apache.maven.plugins:maven-dependency-plugin:3.8.1:resolve
```

Record the pinned builder digest and successful resolution before resuming
generation. An offline resolution proof is not an application parity result.
