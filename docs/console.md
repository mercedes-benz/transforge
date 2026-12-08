<!-- Documents console. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Group AG -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# TransForge Console

The console reads the existing workflow journal and agent receipts; it does
not reconstruct token counts, execution status, or parity from screenshots.
Historic runs without workflow metadata remain visible as evidence. CPU and
memory samples only exist for jobs observed while collection is running.
The workspace uses the Transforge 3.0 cockpit's dark navigation, light
instrument and evidence surfaces, and bundled open-source typefaces.
When the runner collects a turn result and receipt, it removes the AgentRun;
turn evidence remains on disk even after the managed Job is removed.

## Run locally

```sh
bash infra/kind/metrics.sh
AUTH_DEV_BYPASS=true TF4_CONSOLE_PORT=18306 npx tsx src/console/server.ts
```

Open `http://127.0.0.1:18306`. Dev bypass is for loopback development only.
Set `TF4_CONSOLE_DEV_ROLE` to `viewer`, `operator`, `approver` or `admin`
(default) to exercise permissions locally; it is not a client-controlled role.

For an allowlisted remote conversion target, `TF4_PUBLICATION_MODE=host`
publishes the validated commit to `tf4/<runId>` with the console host's Git
configuration, without force. The default `job` mode uses the
namespace-local `tf4-git` Secret in the publication Job only. These release
refs still require all applicable publication gates; see [checkpoint and evidence storage](aks-run-evidence.md).

### Egress isolation

The dev-local `kind-tf4` cluster does **not** enforce the tested Kubernetes
NetworkPolicy: with a deny-all egress policy selecting one probe pod, both that
pod and an unselected control pod reached the same synthetic HTTP server.
The Console and new run receipts report **egress isolation: unenforced**.
Do not use this cluster or a namespace on it for isolated candidate execution.

Provision the separate `kind-tf4-verify` cluster with Kind 0.31.0, Helm 3 and
`bash infra/kind/verify-up.sh`. It uses pinned Calico 3.31.4, a separate Docker
network, a loopback API binding, and its own kubeconfig
(`~/.kube/tf4-verify` by default). It does not mount the dev-local runs
directory or change the existing cluster's networking. Crossplane 2.4.4
and its Kubernetes provider are installed separately from dev-local.
Verify policy enforcement before executing any candidate there:

```sh
TF4_VERIFY_KIND=1 ./node_modules/.bin/tsx --test tests/verify-isolation-kind.test.ts
```

The enterprise builder defaults to verification kind. For the opt-in Azure
path, see [AKS candidate verification](aks-candidate-verification.md). The first
Crossplane-managed Job resolves and scans the Maven and npm dependency trees
before compiling the committed backend and frontend. A second Job packages
only the executable JAR with the built frontend in a pinned Java runtime.
The packaging job has no egress,
and neither job has model credentials or a Kubernetes API token. Build and
preload the helper images from `images/agent-verify-{builder,packager}`; set
`TF4_VERIFY_BUILDER_IMAGE` and `TF4_VERIFY_PACKAGER_IMAGE` to their imported
manifest digests and `TF4_VERIFY_MAVEN_MIRROR` to the trusted, reachable Maven
mirror's IPv4 URL. The build only allows egress to that address and port. npm
installation is offline; builds requiring an uncached npm dependency fail
closed. The Console worker and CLI record the immutable candidate image in
`receipts/image-build/<candidate-sha>.json`. Use `TF4_VERIFY_BUILD=1` with the
same settings to run `tests/verify-image-kind.test.ts` and
`tests/enterprise-build-kind.test.ts`.

Enterprise database decisions require a sanitized legacy seed export, not a
candidate-generated fixture. Place the file under the verifier-only
`TF4_VERIFY_SEED_DIR` and enter its relative path and SHA-256 in Database
access. The version 1 JSON format is `{version, sourceCommit, tables}`; each
table has `{table, rows}` and each row includes every mapped column. Use JSON
strings for decimal values and temporal values, safe integers for integral
values, booleans, and null. Include `rows: []` explicitly for each verified
empty table. Missing, mismatched, or incomplete exports block verification.
TF4 records the cited Torque/SQL structure in
`inventory/schema-structure.json`; conflicting legacy declarations block
structure parity rather than being silently normalized.

For mutation DB-diff, select **Read-only corporate snapshot Secret** and enter
only its Kubernetes Secret name. The name references an operator-managed Secret
in the dedicated `tf4-snapshot-*` namespace on `kind-tf4-verify`. Bootstrap
that namespace with the verifier Crossplane ProviderConfig, restricted pod
policy, and deny-all networking, and do not place model or candidate jobs
there. The Secret's keys are `host` (TLS server name), `database`, `username`,
`password`, and `ca.crt`. Use a role with only SELECT access to the approved
tables. The snapshot job mounts those keys read-only, verifies the DB server's
certificate, and receives egress to only the configured DB IPv4 address and
port. The sanitized export remains a separate input; it is not a live
connection, and cannot substitute for before/after snapshots.

Set `TF4_VERIFY_POSTGRES_IMAGE` and `TF4_VERIFY_FLYWAY_IMAGE` to immutable
PostgreSQL and Flyway images for deployment verification. The verifier runs
committed, versioned SQL migrations from
`backend/src/main/resources/db/migration` with a separate migration role,
then starts the pinned candidate with a restricted application role and
Flyway disabled in the application. It checks the Spring Actuator health,
readiness, and liveness endpoints, an actual database connection, and the
database snapshot before and after startup. Receipts are stored under
`receipts/deployment`. Run the isolated fixture with `TF4_VERIFY_DEPLOY=1`
and `tests/verify-deployment-kind.test.ts`.

Enterprise runs checkpoint the source inventory, then wait for the NFR
contract and **Operator decisions**. The run shows which file exclusions,
library dispositions, production schedule and DB inputs are missing. Submit
decisions on the run, not in the project defaults drawer, to recheck the frozen
inventory. An incomplete submission opens another review round; the original
plan is retained. Crawl approval follows a complete review.

The run groups unassigned files by classifier and path glob, and missing
libraries by package prefix or JAR family. Expand a group to see the exact
inventory members. Review or edit its reason and library disposition, then
accept or reject it. Accepting stages the individual entries; only submitting
decisions records them. Globs never apply to other files, and unmapped
libraries and unclassified files remain blocking until explicitly decided.
Library suggestions use the playbook's `<id>.libraries.yaml` mapping and
the project's architecture contract.

For interactive enterprise conversions, select **Live replay** in the run
drawer. **Strict Twin Parity Gate** always selects it, including for existing
strict runs without the newer option. Selection does not provision the
verifier: the drawer reports whether build, deployment and replay settings
are configured. The Console loads `console-verifier.json` from its run
storage root on startup. It requires `cluster: "kind-tf4-verify"`, immutable
`builder`, `packager`, `postgres`, `flyway` and `browser` image references,
a credential-free `mavenMirror` URL and an absolute `seedDirectory`. Keep
the deployment-local file outside version control and restart to load
changes. Configuration does not imply that all dependencies are reachable.
For live corporate DB-diff, also configure `snapshot` with the verifier
namespace, IPv4 endpoint and optional port. Operators select the Secret by
name in the run; credentials are not part of the Console configuration.
For environment-based CLI configuration, set
`TF4_VERIFY_BROWSER_IMAGE` to the immutable browser-controller image in
the verifier cluster, in addition to the isolated build and deployment
settings above. Live replay compares screens and
rendered action outcomes from the locked manifest, using the existing
authenticated legacy session. The candidate UI must issue the reviewed GET
API request for an action to count as covered. The DB-diff verifier additionally
requires the selected snapshot Secret, `TF4_VERIFY_SNAPSHOT_NAMESPACE`,
`TF4_VERIFY_SNAPSHOT_ENDPOINT` (IPv4), and per-action approvals. The
optional `TF4_VERIFY_SNAPSHOT_PORT` defaults to 5432. An interrupted mutation
dispatch cannot be retried for the same run, candidate, and action. Use
`TF4_VERIFY_REPLAY_LIVE=1` with `tests/verify-runtime-replay-kind.test.ts`
to exercise the synthetic endpoints, TLS snapshot verifier, and signed receipts.

### Console authentication

See [Console authentication](console-authentication.md) for Keycloak OIDC
and trusted gateway configuration.

## New Project / Run

Set `TF4_CONSOLE_RECOVER_WORKER=1` on the single local Console worker to
recover pending DBOS workflows when the Console starts, without launching a
new run. Use the same DBOS application version and database as the waiting
workflows, and do not enable this on a Console that uses a separate worker.

For an optional sign-in vision signal, set `sessionVisionSelector` to a reviewed,
non-sensitive region of the main document in the project YAML. Leave it unset
if no such region is available. The browser captures only that region after
Resume, masking form controls and embedded media and suppressing text. A DBOS
step classifies it with `gpt-6-luna` in the isolated `signin-vision` AgentRun
(`bash images/build.sh signin-vision controller-browser`; requires the current
AgentRun XRD). Enable this only with an approved `tf4-llm` model endpoint. The
classified image stays in run evidence and vision alone cannot mark a session
signed in or override a timeout. If vision cannot corroborate the browser's
evidence, the existing deterministic sign-in decision is unchanged.

The drawer lists project/playbook YAML and agent definitions from the
repository. Codex needs its image loaded into kind; Devin and Claude are not
implemented. To allow live baselines, configure `TF4_CONSOLE_LEGACY_HOSTS`
as a comma-separated list of exact hosts (include the port for non-default
ports). Only list controlled origins intended for browser parity.
For legacy entry points that require a query string, also list each exact HTTPS
URL in `TF4_CONSOLE_LEGACY_URLS` (comma-separated). Never place credentials or
session tokens in an entry URL.
`TF4_CONSOLE_TWIN_BASELINE` and `TF4_CONSOLE_CONVERSION_BASELINE` optionally
prefill the old application URL for existing projects. For new conversion
projects, configure `TF4_CONSOLE_SOURCE_HOSTS` to allow HTTPS Git source
origins, or stage a repository under `runs/legacy-sources/`. Twin projects
require a staged source checkout. New conversion targets are created under
`runs/project-targets/`; the API cannot overwrite existing project YAML.

Visual parity compares an independently rendered page from each side and
requires screenshot SSIM, matching visible DOM structure, and matching
computed CSS and geometry. Twin playbooks can declare `visualParity` with
required authenticated workflow checkpoints and minimum scores. OpenMRS
captures home, registration, search, and vitals; a missing checkpoint or a
score below a declared minimum blocks promotion. An unavailable baseline
fails this gate. Turning
off strict twin parity permits retaining a candidate with failing functional
checks; it never bypasses promotion checks to deploy that candidate.

## Configured project profiles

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

## Metrics

The kind installer verifies the pinned metrics-server release manifest and
uses the local kubelet certificate and hostname for scraping. Run it again
after recreating the kind cluster. In a deployed cluster, use its managed
metrics API instead of the kind installer.

The Console queries Kubernetes using the `kind-tf4` context and `tf4`
namespace. When deploying to a different cluster, check that the Console's
Kubernetes configuration resolves those names before relying on telemetry.
Every 15 seconds the Console samples running `tf4-` Job pods and stores
deduplicated samples in `tf4_console_job_samples` in TF4 Postgres. CPU is
reported in millicores; memory is working set.
Active Jobs are nonterminal Jobs with `status.active > 0`. Workers are
unfinished AgentRuns backed by an active Job with a non-terminating Running
pod. Pending pods can count toward active Jobs but not workers.
Replayed candidates link to the generation run rather than presenting the
replay as a zero-token generation.
Short-lived jobs can finish before the first sample. Missing samples are
shown as unavailable, not zero. If live Job and worker counts are both
unavailable, check Job listing access first. If only the worker count is
unavailable, check AgentRun and pod listing access as well.
