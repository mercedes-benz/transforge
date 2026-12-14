<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Twin contract review and Golden Master

For a new twin generation launched from the Console, an approver reviews the
Step 5 contract before Step 6 can dispatch. The draft includes API checks, the
declared runtime schema, and browser/visual checks. Request configuration is
represented by its digest rather than raw request values. The approval is tied
to the exact contract SHA-256; a changed contract requires a new review. Each
implementation turn receives the approved seal, not the Golden Master fixtures.

## Synthetic fixture adapters

A twin playbook can opt in with `goldenMaster.database` listing the required
database check IDs, plus nonempty API and browser checks. The trusted worker
driver must provide a `goldenMaster` adapter for a disposable
`synthetic-local` or `synthetic-kind` environment. Do not connect an adapter
to real application data. Existing drivers do not opt in automatically.

- `captureLegacy` receives only legacy context and the approved contract. It
  must return HTTP status, boolean field assertions and array counts; browser
  condition results; and database counts keyed by contract check ID.
- `observeCandidate` receives the candidate checkout, commit, and run directory
  and returns the same shape. It must observe the candidate without calling or
  starting the legacy runtime.
- Neither side should write raw bodies, headers, DOM, screenshots, or database
  rows for this feature. The recorder projects only the declared observation
  fields into the bundle and verifies completeness before storage.

The default store writes versioned, content-addressed bundles under
`golden-master/`, separately from generation provenance. The worker can
inject a `GoldenMasterStore` with immutable digest-addressed reads and writes.

Offline verification checks the bundle digest, version, source revision, and
reviewed contract digest before invoking the candidate observer. Re-evaluation
of a prior candidate uses its recorded baseline. When the legacy runtime is
unavailable, an offline pass is evidence only: it cannot replace live parity,
authorization, or any other promotion requirement. Verification receipts are
written under `receipts/`, per iteration when applicable.
