---
name: source-fidelity-v2
description: Translate only behavior supported by source evidence.
metadata:
  trigger: Use when a task cites legacy source or a frozen behavior contract.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Source fidelity

## Process

1. Locate the cited source and identify the observed input, decision and output.
2. Translate the behavior within the assigned scope without inferring missing branches.

## Verification

- [ ] Each changed behavior has a citation.
- [ ] Unknowns are reported separately from observed behavior.

## Anti-Rationalization

Example: If a referenced default is absent, report that gap instead of choosing a value.

## Red Flags

- Inferred defaults or an uncited input, decision, or output.
