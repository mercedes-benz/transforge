<!-- Describes the optional AKS npm proxy and offline npm cache proof. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# AKS npm cache

Verdaccio caches npm metadata and tarballs on its own volume. It is not
the npm CLI's `_cacache`, and it is not used by the offline verifier over
the network. For Maven, continue to use `TF4_VERIFY_MAVEN_MIRROR` and
`TF4_VERIFY_MAVEN_OFFLINE_CACHE`; Maven and npm caches are independent.

## Proxy

Use Verdaccio 6.11.4 from the pinned upstream index
`verdaccio/verdaccio@sha256:12aa308710fae79576f9901bdcf5caf06dcb2abee52f6d6a25c2ee98fff32614`.
Build the TF4 `npm-proxy` image with `images/npm-proxy.Dockerfile`.
Scan the exact image for the target architecture, sign it and independently
verify the signature before applying anything. Do not use an unsigned image
or relax admission.

The proxy is opt-in, separate from the standard AKS deployment. Confirm
that `registry.npmjs.org` and its current IPv4 endpoints are approved
for the target cluster. Render and review:

```sh
node infra/aks/render-npm-proxy.mjs "$APPROVED_NPM_PROXY_IMAGE" "$APPROVED_NPM_UPSTREAM_IP"
```

Pass each approved upstream IPv4 address as a separate argument. The
renderer grants the proxy HTTPS egress only to those addresses; the
namespace's existing Kubernetes DNS policy provides DNS. Refresh the
allowlist through review if the upstream changes addresses. The cache
service is cluster-local. Only the warming Jobs in the same namespace
may access it, and those Jobs may not connect directly to the upstream.
Do not give ordinary AgentRuns this label or access. They continue to
use the dependency catalog generated from the approved CLI cache.

## Warm and prove each lockfile

Use reviewed manifests from the exact candidate and record the SHA-256
of both files. With a scanned and signed npm-capable image, run a
short-lived Job labeled `app: tf4-npm-cache-warm` in the proxy namespace.
Target the AKS `agents` pool, tolerate `workload=tf4-agents:NoSchedule`,
disable its service account token and mount only the two input manifests
and the provisioning script read-only. Use a fresh disposable writable
cache directory. With `npm-cache.mjs` mounted at `/scripts/npm-cache.mjs`:

```sh
node /scripts/npm-cache.mjs warm /manifests /cache "$PACKAGE_SHA256" "$LOCK_SHA256"
```

The script accepts only integrity-pinned npm upstream tarballs. It uses
the internal registry without altering the original lockfile. Warming
uses verbose npm logging and does not retry failed fetches. On failure,
capture the redacted npm debug log from `/cache/_logs/` before deleting
the Job. Do not include logs in the cache artifact. Transfer
only the resulting `_cacache` and the hash-bound manifests to a separate
Job on the `agents` pool, with a **deny-all egress** policy in a
temporary proof namespace. Use the same npm image for both Jobs.

```sh
node /scripts/npm-cache.mjs prove /manifests /cache "$PACKAGE_SHA256" "$LOCK_SHA256"
```

`prove` runs `npm ci --offline --ignore-scripts --no-fund --no-audit`;
the registry URL selects the same cache keys as the warm step, not a
network destination. Record the proved lockfile hash, signed npm image
digest, and cache archive hash. Delete both Jobs and the temporary proof
namespace. Do not copy npm configuration, credentials, logs or
`node_modules` to shared storage.

Both `warm` and `prove` then check that every lockfile package that applies
to the Job's platform is installed: its `os` and `cpu` (and `libc`, when the
lockfile has one) must match, and an optional package whose `engines.node`
excludes the running Node is skipped. npm does not fail when it skips an
optional native package, such as a bundler's `@rolldown/binding-linux-x64-gnu`,
so the script fails with `Missing platform packages: <name@version, ...>`
instead. A lockfile without `libc` needs both the glibc and musl packages.
At build time, a web build that cannot load such a package is reported as a
verifier environment problem and blocks the run rather than starting repairs.

After approval, publish only the reviewed cache to dedicated storage.
For AKS verifier use, mount it read-only, point
`TF4_VERIFY_NPM_OFFLINE_CACHE` at its parent directory and set
`TF4_VERIFY_NPM_PROXY_CACHE=1`. This selects proxy-keyed cache entries for
the existing offline build. It grants no network access to the verifier.

For the isolated worker, merge
`infra/aks/isolated-worker-npm-cache.patch.yaml` into the reviewed
isolated Deployment during manifest rendering. This strategic merge
patch is intentionally not included in the default AKS kustomization.
It requires a separate `tf4-npm-offline-cache` claim in the same namespace.
Before deployment, populate its root with only the `_cacache` directory
from the approved, checksum-verified cache archive. Make it readable by
the worker UID, remove the writer Job and confirm there is no writable
alias on the worker. Do not substitute the Verdaccio storage or a runs
volume. Neither the patch nor the offline cache enables network access.
