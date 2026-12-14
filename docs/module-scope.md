<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Reviewed module scope

For a live conversion increment, an approver can supply optional **Module
scope** JSON on the run. Use the displayed frozen `inventorySha256`, a
`name`, the selected `entryPoints` IDs (including linked screens and their
required actions), uppercase `tables`, supporting tracked `files`, and a
`deferredReason`. Confirm runtime dependencies such as authentication,
permissions, templates, and data access that the static inventory cannot
infer. Scope does not replace full file and FOSS disposition review.

TF4 validates the whole legacy seed export before projecting the reviewed
tables and their foreign-key dependencies; the candidate must match every
table and column of the projected schema exactly. The full inventory and
original replay draft are retained. Review the effective scope and the
selected/total entry-point count when freezing the contract. That count
measures planned scope, not parity passed.

Module scope is not available for playbooks with a separate frozen dispatch
contract: their dispatch proof still binds the full entry-point set.
