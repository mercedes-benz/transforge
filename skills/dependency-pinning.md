---
name: dependency-pinning
description: Keep application dependencies reproducible in the approved offline build.
trigger: Use when a change requires adding, replacing or resolving a dependency.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Dependency pinning and offline npm

## Steps

1. Check the approved catalog and keep the existing dependency when it satisfies the task.
2. If a change is required, use an approved exact version and keep the manifest and lockfile consistent.

## Completion checklist

- [ ] Coordinates and versions match the approved catalog.
- [ ] No unapproved registry or online fallback was added.

## Stop when unsure

Example: If a required tarball is absent from the approved cache, report the exact package and version instead of substituting an unverified one.
