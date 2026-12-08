<!-- Documents the workspace takeover safety contract and integration status. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# AgentRun workspace takeover

Workspace takeover is disabled by default. The start route and its button require both
`TF4_CONSOLE_WORKSPACE_TAKEOVER=1` and `TF4_WORKSPACE_TAKEOVER_FENCE=1`.
Do not set either flag outside controlled tests. The editor also requires the
project-admin [OIDC policy](console-authentication.md#project-workspace-administration),
`TF4_CONSOLE_PUBLIC_URL`, `TF4_CONSOLE_NAMESPACE`, and the approved digest in
`TF4_WORKSPACE_EDITOR_IMAGE`.

## Worker contract

1. Check eligibility under the run's admission lock before taking the fence.
   Credential denial records the actor and reason without fencing or suspending
   the run. For an eligible request, acquire the durable fence and pin the
   observed Pod in the same transaction. A missing Pod is not proof that its
   writer terminated. Check termination against the pinned Pod and its
   containers; do not allow replacement Jobs or agent dispatch while fenced.
2. Capture an immutable copy only after verifying that every writer stopped
   under that fence. The worker journals this ordering through the ESB.
   A missing, unknown, or running writer prevents both capture and fallback
   and records a quiescence failure without releasing the fence.
3. If capture fails after quiescence, leave the run paused. Restore only the
   worker-selected, last verified checkpoint, after project-admin approval for
   this request. Show the operator: **Interrupted-turn edits may be lost when
   using the last verified checkpoint.**
4. Use a dedicated namespace with image signature enforcement for the editor.
   Start the NetworkPolicy before the Pod and mount a per-session claim that
   contains only a sanitized capture. The resource definition admits only
   Console ingress, has no egress, and gives the editor no workload credentials.
5. Reauthorize the actor on the Console proxy and terminate idle sessions.
   Before resume, prove the editor has stopped, record the actor and diff, and
   re-enter the owning workflow's normal validation steps.

## Integration prerequisites

- The AKS bootstrap runs as PID 1 with an isolated PID namespace. On SIGTERM
  it stops the runtime and its descendants (including detached processes),
  verifies that no live child processes remain, and publishes the workspace
  archive to the existing transfer volume by rename. The Job allows 60
  seconds for termination; a separate preStop hook is unnecessary because
  kubelet signals PID 1 directly. Forced deletion, node loss, and expiry of
  the termination grace period can still prevent capture.
- The runner pins the AgentRun's observed Job UID and its single owned Pod UID
  in the request, adds a Pod finalizer, and only then requests one-way Job
  suspension. It waits for suspension and terminal states for the retained
  Pod's containers, commits the observation to the DBOS database, and removes
  its finalizer. A missing or replaced Pod without proof is not interrupted.
  This is turn-level evidence, not proof that all workflow writers stopped.
- Kubernetes RBAC cannot filter Pod get, list, watch, or patch by label. The
  worker's Pod Role grants access only in its own namespace; an admission
  policy restricts its Pod updates to changing the takeover finalizer on
  AgentRun-labelled Pods. Pod reads remain namespace-wide; inventory uses a
  Job UID label selector and also verifies the actual controller owner UID.
- The root conversion stages and legacy context children have an opt-in
  DBOS database admission fence (`TF4_WORKSPACE_TAKEOVER_FENCE=1`).
  Acquiring it snapshots active stage registrations and prevents subsequent
  stages and child dispatch. The runner commits the AgentRun registration
  under its parent or child writer before applying the manifest, checks
  admission again before sending it, and records the UID from the API
  response. An uncertain create leaves a registration without a UID; it is
  not evidence that no writer ran. This does not retire Kubernetes writers.
  Keep this flag off until the worker can quiesce and resume an enrolled
  run; mixed guarded and unguarded workers are not supported.
- Enterprise generation and repair steps journal a proved interruption, then
  bind the captured archive to the request by SHA-256. Capture currently
  requires a single registered writer and no remaining active admissions.
  The worker waits for a durable, request-bound resume record with actor and
  diff digest. The diff compares two verified archives, is stored by digest
  on the runs volume, and is bound to the actor who started the request. A
  recovered generation slice still passes source scope checks
  before its normal validation stages. The interrupted turn charges its
  reserved raw-token allowance, marked as an estimate in the receipts and
  Console; it is not a measured sample for generation budget calibration.
- A passing wave verification gate records the candidate and generation
  ledger together, separately from the pre-verification publication
  receipt. Failed capture pins the verified checkpoint to the request.
  An entitled project administrator who started the takeover can approve
  that checkpoint, not supply a different one. If none exists, the run
  stays paused and the request records the unavailable reason.
- The editor image is built from the digest-pinned Alpine base with ttyd
  1.7.7-r0, [MIT licensed](../LICENSES/MIT.txt), and BusyBox `vi`. The
  historical ttyd advisory CVE-2021-34182 concerns 1.6.3. The upstream
  ttyd 1.7.7 container uses Ubuntu 20.04 and was not selected. To build the
  candidate, run `docker build -f images/workspace-editor/Dockerfile -t tf4/workspace-editor:local .`.
  Scan the complete image with the repository's pinned Trivy scanner, review
  its package licenses, and sign the final registry digest before permitting
  deployment. The resource definition expects that approved registry digest.
  The declared Pod lifetime is a hard cap, not a substitute for proxy idle expiry.
- Prepare editor copies only the verified capture to a new PVC in a dedicated
  deny-by-default namespace. Resume closes the retained editor, reads the PVC
  through a read-only transfer Pod, and records the actor-bound archive and diff
  before waking the owning workflow. Transfer failures leave the run paused.
- For local verification, `bash infra/kind/verify-up.sh` installs the AgentRun
  composition in `tf4-verify` with its own `infra/kind/verify-state/runs` mount.
  Set `KUBECONFIG=$HOME/.kube/tf4-verify`, `TF4_AGENT_KIND_CONTEXT=kind-tf4-verify`,
  and `TF4_KIND_RUNS_DIR=$PWD/infra/kind/verify-state/runs` for the isolated
  recovery test. Do not load the model-credential Secret into that cluster.
- The browser fixture lives in `tests/fixtures/takeover-browser-kind.yaml`.
  Apply it only to `kind-tf4-verify`, after loading the fake agent and the
  local runtime and digest-pinned editor images. In the fixture namespace,
  create the `browser-fixture` ConfigMap from `takeover-browser.ts` and the
  `editor-image` ConfigMap with the local editor digest as its `image` value.
  Port-forward 18307 and 18308 to the fixture Console Pod. Once the fake
  AgentRun Pod is ready, run `takeover-browser.py` with local Playwright and
  Chrome and set `TF4_VERIFY_SCREENSHOTS` to a persistent evidence directory.
  The fixture logs the owning gate result and verifies the actor-bound events.

## Follow-up: model credential broker

Keep reusable model keys in a broker outside the workspace-writing Pod. The
agent should use only a per-turn capability scoped to the run, model, budget,
and expiry. Revoke that capability when quiescing the turn and confirm it can
no longer be used before exposing the capture. Keep credentials out of prompts,
responses, mounts, and logs. A secret-free editor cannot remove credential
material already written into a snapshot; archive validation and secret scans
are not substitutes for separating the credentials from the writer. The broker
is not implemented, and takeover remains disabled by default.
