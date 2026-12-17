<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Candidate checkpoints and run evidence

Remote enterprise verification first preserves the exact frozen candidate
under `refs/heads/tf4/<runId>-candidates/<step>` in the allowlisted private
target repository. Each ref is a recovery checkpoint, not a release or
promotion. A publisher Job uses only its repository-bound `tf4-git` Secret
and an exact Git bundle, verifies the advertised SHA, and stops verification
if publication cannot be confirmed. It does not force-push and refuses an
existing checkpoint with a different SHA. Keep the checkpoint namespace
create-only on the Git server and exclude these refs from release workflows.
Do not issue the publisher credential write access to protected main branches.

If the deployment has no approved publisher credential, explicitly set
`TF4_CANDIDATE_RETENTION=bundle` on the worker. It will keep the frozen
candidate at `candidates/<step>.bundle` on the run volume instead. The
receipt records the relative path, SHA-256, and verified checkout commit.
Restore only after checking the receipt's digest and cloned commit. Keep
bundle files private; they contain Git history. Remote publication is the
default and never falls back after a failed push. This setting does not
disable any final target publication or parity gate.

For AKS worker rollout, set `TF4_PUBLICATION_MODE=aks`, supply a signed,
digest-pinned `TF4_CANDIDATE_PUBLISH_IMAGE` in the deployment registry, set
`TF4_CANDIDATE_PUBLISH_PVC` to the worker's existing runs claim, and set
`TF4_PUBLISH_EGRESS_CIDRS` to the approved Git destinations (comma-separated).
Final and checkpoint jobs mount only their bundle directory, read-only.
Rollout checks signature admission and the publisher Job policy with
server-side dry runs. The namespace-local `tf4-git` Secret must bind the
approved exact target repository. Do not grant agents access to this Secret.

Set the same `TF4_CATALOG_TENANT` for Console and worker using the approved
`tf4-tenant-…` identifier. The existing database path applies the catalog
migration before use. Project creation persists the selected bundled
playbook with its launch settings; `POST /api/playbooks` can create another
project-scoped playbook from a compatible bundled template. Existing file
projects and bundled playbooks remain readable.

The existing Azure Files `runs` PVC also holds each run's crawl approval,
bounded discovery recording, replay manifest and signed parity evidence in
its per-run directory. Keep these artifacts on TF4 storage; do not export
browser session data, credentials or unreviewed captures. Verify the run PVC
mount and its backup/retention policy before starting a recording. Reconstruct
candidate Git history from the verified ref or bundle in
`inventory/candidate-checkpoints/<step>.json`, not from a run-file export.
