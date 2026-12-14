---
name: java-migration
description: Preserve source-backed Java behavior during incremental Struts migration.
metadata:
  trigger: Use for Java generation or repair under the Struts-to-Spring playbook.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Java migration

## Process

1. Start with the assigned unit or verifier finding. Follow its citations to the relevant legacy route, dispatch condition and service.
2. Translate only the cited behavior within the assigned write scope. Preserve ordering and failure behavior when crossing the controller, service and data boundaries.
3. If evidence is missing or contradictory, report the unit and citation gap. Do not invent defaults or create verifier evidence.

Leave dependency installation, compilation and parity checks to the independent verifier.

## Verification

- [ ] The route, dispatch condition and service calls follow the cited source.
- [ ] Changes stay inside the assigned files and preserve locked behavior.

## Anti-Rationalization

Example: If two source branches imply different denial outcomes and the contract does not select one, report both citations instead of inventing a default.

## Red Flags

- Uncited behavior, scope expansion, or fabricated verifier evidence.
