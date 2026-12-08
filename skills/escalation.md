---
name: escalation
description: Keep approval and scope decisions with the operator.
trigger: Use when evidence is incomplete, requirements conflict or a task reaches an approval gate.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Escalation and human gates

## Steps

1. Separate safe work from the action requiring a decision.
2. State the missing evidence or approval and the smallest next action for the operator.

## Completion checklist

- [ ] No approval was assumed or simulated.
- [ ] The report names the blocker and what would resolve it.

## Stop when unsure

Example: If a test would write to a live legacy system, stop and request an operator decision rather than running it.
