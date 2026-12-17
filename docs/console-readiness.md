<!-- Documents the read-only Console preflight. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Console Setup & Readiness

Sign in as a global Console admin, open **Setup & Readiness**, enter a
conversion project ID, and select **Check readiness**. The read-only endpoint
is `GET /api/readiness?project=<id>`. It does not start a run, change a
deployment, or grant credentials. The model and budget checks read the
project launch defaults and its explicit source-only budget policy; they
do not call a model provider or estimate a run's token use.

The remaining checks report results of an independently operated worker
preflight. Give the Console a **read-only**, operator-controlled mount outside
the runs volume and set `TF4_CONSOLE_READINESS_DIR` to its absolute path.
Set `TF4_CONSOLE_READINESS_WORKER_DIGEST` to the actual deployed worker image
digest (including the `sha256:` prefix). Do not let agents or projects write
to this mount. The Console trusts results from that mount; the file is not
a signed attestation.

For each project, the operator-owned runner writes `<project-id>.json`
atomically with:

| Field | Value |
| --- | --- |
| `version` | `1` |
| `projectSha256` | Lowercase SHA-256 of the exact project YAML bytes |
| `workerImageDigest` | Observed, deployed worker image digest |
| `observedAt` | UTC timestamp of those checks |
| `results` | Object with `pass` or `fail` per completed check |

Report `source` after checking the worker can fetch the pinned source;
`verifier` after checking permitted verifier operations and that unrelated
namespaces are denied; `registry` after checking candidate repository push
authorization and its scope; `npmCache` after confirming the read-only mount
and offline use; `signature` after independently verifying the image;
and `admission` after checking the enforcing server-side admission dry-run.
Record only outcomes, never command output or credentials. Refresh when
worker settings or permissions change, even if the image digest is unchanged.

Missing, invalid, mismatched, future-dated, or older-than-15-minute evidence
does not pass: the UI displays **Unverified** with remediation. The Console
does not execute these worker probes itself and this release does not install
a collector. Neither the page nor the API substitutes for launch-time gates.
