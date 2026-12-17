<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->
# Kubernetes twin preflight

Run from the repository root in the isolated worker's deployment environment:

```sh
npm run preflight -- --project <name>
```

Inside the runtime image, which does not include npm, use
`node --import tsx src/checks/preflight.ts --project <name>` from `/app`.

By default, this does not create Kubernetes resources. It never launches a
Console workflow or modifies admission settings. It verifies the Kubernetes identity with `kubectl auth whoami`;
do not run it with admin credentials or disable the identity check. The command
fails closed at the first failing stage and emits sanitized JSON status lines.

For diagnostics while a legacy fixture is stopped, append
`--skip-legacy --no-model`. These flags explicitly skip legacy HTTP probes
and the model request; other checks report independently. If the replay fails,
the AgentRun dry-runs use the recorded asset plan and do not imply that replay
passed. Diagnostics never report launch readiness and exit nonzero on a failed
check.

To rehearse a twin playbook that opts into **Legacy runtime unavailable**, use
`--legacy-runtime-unavailable "Fixture offline" --allow-salvage-job` (add
`--no-model` to skip the model probe). This records the reason for skipping
legacy readiness and role probes, omits the legacy browser dry-run, and records
legacy browser and parity as blocked. Source preparation, authorized Kubernetes
salvage, generation dry-runs and the target browser dry-run still execute.
This remains a diagnostic, not promotion clearance.

- `projects/<name>.yaml` supplies the pinned source and deployment driver.
- `projects/<name>.preflight.yaml` selects the deployed playbook, the worker
  service-account name's environment variable, readiness and setup paths, the
  release health URL and optional JSON status, a GET role probe from the playbook,
  and the planned browser turns (including image, mode and Secret name binding).
  Keep those turns in sync with the project driver.
  The playbook supplies the probe URL, expected array fields,
  role inventory, asset/slice contract, and Kubernetes schema salvage Job.
- Supply the configured worker namespace, composition, image mappings, runs
  directory, database, admission inventory and DNS settings. The pinned source
  checkout must already be present at the project-declared path.
- Inject existing **synthetic** role profiles as Basic/Bearer authorization
  headers through the named environment bindings; never use real accounts.
  For target service-account profiles, `playbook-client` can acquire a fresh
  token from the playbook's OIDC client credentials instead. The command
  does not provision users or create temporary OIDC clients as the parity
  workflow may do. Missing injected profiles are reported as `not-configured`
  per role and side and fail the check. Each role must return 200 on both systems;
  anonymous requests must return exactly 401.

The replay reads the actual launch asset snapshot and stages the pinned source.
By default it reports schema salvage and the graph write as skipped; a normal
invocation with this omission is incomplete and exits nonzero. If temporary
Jobs are authorized, append `--allow-salvage-job`. This runs the real workflow's
digest-pinned salvage Job from the deployed playbook (a real Kubernetes Job,
not a dry-run) and checks the graph/AGE write in a rolled-back transaction.
Playbooks without a deployed Job declaration fail this check rather than
falling back to worker-local tooling. The replay never requires Python in the
worker or creates DBOS or receipt rows. It deletes the scratch checkout before
returning.

All generation slices and declared browser turns use the existing AgentRun
manifest builder and server-side dry-run under the worker identity. This checks
admission of the AgentRuns, not successful image pulls or the execution of their
composed Jobs. Capacity is a snapshot, not a reservation.

For the model check, provide the same model route settings as the generation
runtime and inject a separately authorized probe credential as
`TF4_PREFLIGHT_MODEL_API_KEY` only in the approved environment. Do not extract
or reuse the Codex container's Secret in the worker. The probe credential must
have access to the same model and endpoint. Supply `TF4_PREFLIGHT_MODEL_SCHEMA` from a trusted, offline
capture of the Responses tool list sent by the exact pinned Codex image with
the deployed model and tool mode. The JSON fields are `image` (full digest
reference), `model`, `mode` (`stock` or `function-only`), and `tools` (complete
array, not tool names). Do not include request headers, prompts, or credentials.
For stock configurations known to send custom tools, set `stockRequiresCustom`
so a capture without those tools fails before sending the request. The probe
uses the configured versioned route and approved DNS destination with a fixed
prompt, no tool execution, and up to 16 output tokens. Tool-schema rejection is
reported with the HTTP status and whether the provider identified `tools` as
the rejected parameter.
