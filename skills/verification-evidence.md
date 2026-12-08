---
name: verification-evidence
description: Distinguish a proposed change from independently verified behavior.
trigger: Use before reporting completion or interpreting a verifier failure.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Verification evidence

## Steps

1. Map each change to the supplied requirement or verifier finding.
2. Report which checks ran and what they showed. Leave independent checks to their designated verifier.

## Completion checklist

- [ ] No receipt or expected result was changed to make a check pass.
- [ ] Unrun checks and unresolved failures are listed.

## Stop when unsure

Example: If install fails before the dependency scan, report the scan as not run instead of claiming architecture passed.
