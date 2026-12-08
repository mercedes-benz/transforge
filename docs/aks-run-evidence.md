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

On AKS, configure a verified digest in `TF4_CANDIDATE_PUBLISH_IMAGE` and
set `TF4_CANDIDATE_PUBLISH_PVC` to the existing Azure Files runs claim mounted
at the worker's `TF4_RUNS_DIR`. The publisher mounts only the checkpoint
bundle directory, read-only. Before launch, approve namespace-local job
creation for this publisher with admission restrictions and Git egress only
to the approved target, then verify the scoped Secret and digest on a fixture.
Do not grant agents access to the publisher Secret.

The existing Azure Files `runs` PVC also holds each run's crawl approval,
bounded discovery recording, replay manifest and signed parity evidence in
its per-run directory. Keep these artifacts on TF4 storage; do not export
browser session data, credentials or unreviewed captures. Verify the run PVC
mount and its backup/retention policy before starting a recording. Reconstruct
candidate Git history from the verified ref or bundle in
`inventory/candidate-checkpoints/<step>.json`, not from a run-file export.
