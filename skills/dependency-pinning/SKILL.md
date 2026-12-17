---
name: dependency-pinning
description: Keep application dependencies reproducible in the approved offline build.
metadata:
  trigger: Use when a change requires adding, replacing or resolving a dependency.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Dependency pinning and offline npm

## Process

1. Check the approved catalog and keep the existing dependency when it satisfies the task.
2. If a change is required, use an approved exact version and keep the manifest and lockfile consistent.
3. During salvage/planning, write `foss-mapping.json` from the salvaged dependency inventory. Require one entry per legacy library in the version-1 `mappings` array, with exactly one vetted FOSS equivalent or an explicit reviewed drop. A replacement requires `legacyCoordinate`, `fossCoordinate`, `pinnedVersion`, `license` (SPDX), `vettingEvidence` (license, vulnerabilities and compatibility references), and `rationale`. A reviewed drop contains `legacyCoordinate`, `disposition: "drop"`, `rationale` and `operatorAcknowledged: true`. Never supply the acknowledgment on behalf of an operator.
4. Before the wave loop, require the approved freeze of the external API, database and UI interfaces. Dependency substitution must preserve those interfaces; changes require a new freeze and approval.

## Verification

- [ ] Coordinates and versions match the approved catalog.
- [ ] No unapproved registry or online fallback was added.
- [ ] The mapping covers the inventory exactly, with no duplicate legacy entries or unvetted equivalents; otherwise block wave execution.

## Anti-Rationalization

Example: If a required tarball is absent from the approved cache, report the exact package and version instead of substituting an unverified one.

## Red Flags

- Unmapped coordinates, floating versions, missing license or vetting evidence, or unapproved registries.
