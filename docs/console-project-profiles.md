<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Configured Console project profiles

### Remote browser display

Load the `tf4/agent-vnc:0.1.0` image in kind and set `TF4_BROWSER_VNC=1`
on the console/worker to opt in. The console forwards WebSockets only to the
single ready display pod for the selected run, after checking its exact
browser origin and operator/approver/admin session. Outside local dev mode,
set `TF4_CONSOLE_PUBLIC_URL` to the console's browser origin. VNC and
websockify listen on the pod's loopback only; no Service exposes them.
For additional trusted HTTPS gateways, set `TF4_CONSOLE_ALLOWED_ORIGINS`
to a comma-separated list of exact origins (no paths or wildcards).
This only extends the WebSocket origin check; it does not grant a Console role.
Resume is enabled only for eligible suspended DBOS workflows.

Set `TF4_CONSOLE_CATALOG` to a JSON file managed by the console operator.
Each profile pairs a project and
playbook file relative to the repository. The project YAML specifies
the approved source and target repositories. Browser clients only submit
the profile ID; they cannot supply paths or Git URLs.

```json
[
  {
    "id": "migration",
    "label": "Migration demo",
    "project": "projects/demo.yaml",
    "playbook": "playbooks/demo.yaml",
    "history": ["demo-123456"],
    "codeUrl": "https://example.test/team/target",
    "prUrl": "https://example.test/team/target/pull/1"
  }
]
```

`history`, `codeUrl`, `prUrl`, and a prior salvage run ID (`reuse`) are optional. Historical receipts are read
from `TF4_RUNS_DIR` (default: `runs`). Profiles default to `kind: "conversion"`.
`playbooks/<playbook-id>.console.yaml` declares the step rail, durable operation
matches, parity references and preview links. The playbook ID comes from the
recorded workflow input, configured history, or an explicitly archived run.
The UI polls `GET /api/runs/:id/summary` every 15 seconds. Asset approval must
include the summary's `stateVersion`; a stale or missing version returns
`409 Conflict`. The full run endpoint still supplies artifact details.
Set `kind: "twin"` to start generation from a twin playbook with a
`generation` contract; these profiles do not accept `reuse`.
Operators can set `candidateRun` on a twin profile to validate a recorded
candidate again without generating or editing it. The compiler builds the
recorded commit in a separate checkout, using local pinned container images.
The Maven gate keeps dependencies in `~/.cache/tf4/maven/repository` (or
`$TF4_MAVEN_CACHE_DIR/repository`, which can live on a persistent volume).
On first use it seeds that directory from the service user's local
`~/.m2/repository` if present; it does not mount the user's Maven settings.
Start the Maven proxy with `docker compose -f infra/compose.yaml up -d maven-proxy`.
The compile and package containers can only reach the proxy on the internal
`tf4-maven` network. The proxy serves artifacts from `~/.m2/repository`
read-only and caches upstream responses on a named volume. It defaults to
Maven Central for misses; set `TF4_MAVEN_MIRROR_URL` to an approved,
credential-free HTTPS repository before starting the service to use that
upstream instead. Dependency transfers that fail with 429 or 5xx are retried
twice, after two and four seconds. An uncached dependency can still fail if
the upstream remains unavailable or rate-limited. The proxy verifies upstream
TLS with the host CA bundle; set `TF4_MAVEN_CA_BUNDLE` if the host uses a
different CA bundle path.

For enterprise builds, point `TF4_VERIFY_MAVEN_MIRROR` at the verifier-reachable
IPv4 endpoint of a credential-free Maven mirror. The TF4 proxy can serve
the host Maven cache read-only and the verification builder generates its own
settings. There is no fallback to the dev-local validator.
Set `TF4_VERIFY_MAVEN_OFFLINE_CACHE` to the Maven repository directory to copy
that cache into the isolated builder, deny mirror egress, and use Maven's
offline mode. Cache misses fail the build; they do not fall back to Central.
Before compilation the offline verifier resolves Maven dependencies, including
transitives. Generation and patch turns receive the Spring/Maven stack catalog
from that same cache, distinguishing cached JARs from parent and BOM POMs.
Prefer libraries with a fully cached closure and use compatible cached pins in
`dependencyManagement` to repair transitive cache misses.
Set `TF4_VERIFY_NPM_OFFLINE_CACHE` to a dedicated npm cache directory populated
from approved package artifacts ([AKS provisioning](aks-npm-cache.md)). Only its `_cacache` is copied.
The verifier checks the candidate lockfile and installs offline with scripts disabled.
The generated commit remains in the run's `target/` checkout until all gates pass.
A run without fixture settings or a candidate driver is marked `blocked`;
it cannot promote an artifact or update the live preview.
