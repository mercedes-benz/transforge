<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Read-only synthetic evidence import

`modules/legacy-inventory/live-evidence.ts` exposes `importLiveEvidence(source)`
and a read-only adapter, `localLiveEvidence(file)`, for an operator-selected
local JSON export. The importer does not connect to an application, execute
traces, write files, or change any promotion decision.

Version 1 accepts a `synthetic-export` declaration, table/column identifiers
with coarse column types and nullability, and sequenced observations with an
operation, optional table reference, status and result. Capture only those
projections from a disposable synthetic fixture. The declaration is not a
security attestation; never point the adapter at actual customer data.

Unknown fields (including raw URLs, headers, bodies and rows), invalid
references and oversized exports are rejected. The result includes the
SHA-256 of the exact imported bytes so callers can record provenance without
copying the original export into their evidence workspace.
