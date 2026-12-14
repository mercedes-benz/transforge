<!-- Documents console. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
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

ASP.NET Core candidates (playbook `dotnet-to-aspnet-core-react`) use the same
packager image plus a .NET builder built from `images/agent-verify-builder-dotnet`.
Set `TF4_VERIFY_DOTNET_BUILDER_IMAGE` to its immutable digest and provide exactly
one NuGet source: `TF4_VERIFY_NUGET_OFFLINE_CACHE` (a hierarchical feed directory
`<id>/<version>/` holding `<id>.<version>.nupkg`, its `.nupkg.sha512` and `<id>.nuspec`, the layout of a restored NuGet global-packages folder (lowercase ids; `dotnet nuget push` to a local folder writes a flat layout instead), copied into the builder; restore runs in
locked mode) or `TF4_VERIFY_NUGET_MIRROR` (an `http(s)` NuGet v3 index URL that
the build is allowed to reach). Both variables are optional for Spring Boot runs;
without the builder image an ASP.NET Core run fails verification with a clear
message before any namespace is created. When the offline feed is set the
generation prompts list its packages in `contract/nuget-catalog.txt`. The
Console verifier configuration file accepts the matching optional
`dotnetBuilder` and `nugetMirror` keys.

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

When Laravel's static migration review is incomplete, use a version 2 export
with the same table rows, plus `appliedMigrations` (the exact migration IDs
recorded by the legacy migration runner, without `.php`) and `schema` (the
independently introspected final table structure). Each schema table has
`{name, columns}`; each column has `{name, type, primary, foreign?}`, where
`type` is `text`, `decimal`, `integer`, `temporal`, `boolean`, or `binary`,
and `foreign` names a referenced `{table, column}` in the same snapshot.
Use the pinned legacy revision, run its own migrations and seeders in an
isolated database, then capture the final schema, migration ledger and
sanitized rows using read-only access to that same baseline. Do not derive
the schema from seed row keys or from candidate output.

Submit the version 2 export through the same path and digest fields. TF4
checks migration coverage against the frozen source and validates the row
export against every introspected table and column. The static evidence stays
unchanged. `inventory/schema-structure-reconciled.json` and the conversion
contract record the original static digest and unresolved entries alongside
the baseline digest. Review these before approving the conversion contract:
the live baseline describes what remains after all migrations, so tables
renamed or dropped by migrations need not exist under their historic names.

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

Twin run details show a static Architecture panel when diagrams are available.
The baseline uses the pinned Git tree, asset receipt hashes, and any saved
salvage graph. The candidate uses its generated commit and runtime contract.
Download editable Draw.io files and the shared JSON inventory, or view the
read-only SVG previews without an external viewer. These are static evidence,
not proof that a build, contract check, or parity gate passed.

**Current architecture** and **Target architecture** have independent evidence
entries in the run workspace. For a presentation SVG, set
`presentationArchitecture: { rawTokenBudget: 12000 }` in a twin playbook.

For new twin conversions, `taskPlanning: { maxIterations: 2 }` enables the
seven-step workflow: Analyse → Salvage → Analyse again → Architecture →
Generated tasks → Implement all tasks → Deploy and test parity. Unselected
salvage is shown as skipped. Plans are saved before AgentRun dispatch and include
the domain analysis, architecture inventory counts, and configured output slices.
Candidate-specific failed checks return to Generated tasks with the previous
commit and check IDs. The cap includes the initial attempt (allowed: 1–5).
Each attempt preserves its task plan (`twin-task-plan-N.json`), receipt
(`receipts/twin-iteration-N.json`), and available gate evidence
(`iterations/N/`). Infrastructure errors that propagate from the driver stop the
run. Legacy-unavailable parity and promotion remain blocked. Candidate replay
and no-dispatch preflight do not enter the repair loop.
Omit the setting to skip both turns. Preflight never dispatches them. Each
optional Crossplane turn reads the recorded model and proposes only an ordered
selection of component IDs and relation indexes. TF4 rejects unknown IDs,
unknown relations, and missing endpoints, then renders the SVG itself. No
agent-authored markup reaches the Console. If the turn fails or its proposal is
invalid, the workflow records the skipped step and keeps the deterministic
Draw.io and SVG artifacts. The presentation is not a parity result.

To render locally from an existing checkout and salvage graph:

```sh
node --import tsx scripts/render-twin-architecture.ts \
  --project projects/<project>.yaml --playbook playbooks/<playbook>.yaml \
  --source <pinned-checkout> --graph <schema-graph.json> --out runs/<local-run>
```

Use actual paths in place of the placeholders. Replace `--graph` with
`--salvage` to run the playbook's local Liquibase extraction on a clean pinned
checkout. To also render an existing candidate, pass `--candidate` with its
checkout and `--candidate-revision` with its full commit SHA.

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
The optional **Legacy authentication profile** binds authentication to that
exact URL. For conversion projects, **SSO** uses the existing **Legacy
Sign-In** noVNC browser. Supply the session-ready selector and timeout marker;
the operator signs in there, and intake takes no identity-provider credentials.
Existing parity and read-only path requirements still apply.

For Kubernetes twin projects, **Form** requires a registered driver with a
reviewed login workflow. Enter only the name of a dedicated browser Secret
that the operator has provisioned and allowed through admission. Configure
`TF4_TWIN_FORM_BINDINGS` on the Console and worker as a JSON array of
`{ "project": "...", "driver": "...", "url": "...", "secretName": "..." }`
entries. The registered URL and reference must match the approval exactly.
The browser Job reads the Secret; intake, the worker and its database do
not read its values. Existing projects without a profile keep their current
behavior, including the bundled fixture's operator-configured form login.

`TF4_CONSOLE_TWIN_BASELINE` and `TF4_CONSOLE_CONVERSION_BASELINE` optionally
prefill the old application URL for existing projects. For new conversion
projects, configure `TF4_CONSOLE_SOURCE_HOSTS` to allow HTTPS Git source
origins, or stage a repository under `runs/legacy-sources/`. Twin projects
require a staged source checkout. New conversion targets are created under
`runs/project-targets/`; the API cannot overwrite existing project YAML.

Visual parity compares an independently rendered page from each side and
requires screenshot SSIM, matching visible DOM structure, and matching
computed CSS and geometry. Twin playbooks can declare `visualParity` with
required authenticated workflow checkpoints and minimum scores. A missing
checkpoint or a score below a declared minimum blocks promotion. An unavailable
baseline fails this gate. Turning off strict twin parity permits retaining a
candidate with failing functional checks; it never bypasses promotion checks
to deploy that candidate.

Twin playbooks that set `allowUnavailableLegacyRuntime: true` can offer
**Legacy runtime unavailable** with a required reason. With schema salvage
enabled, the worker builds a candidate from pinned source and runs compile,
runtime-contract and target browser checks using the project's configured
fixture. The legacy browser and parity comparison remain blocked, even when
target checks pass. Inspect the candidate and `receipts/target-only.json` in
the run workspace. This mode never promotes the candidate or changes image
admission; do not enter credentials in the reason.

## Configured project profiles

See [configured Console project profiles](console-project-profiles.md) for remote
browser display, project catalogs, candidate replay, and build cache setup.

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
