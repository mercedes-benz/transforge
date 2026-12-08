---
name: api-wiring
description: Trace endpoint, authorization and service behavior from source through the target call graph.
trigger: Use when implementing an endpoint or responding to route, dispatch or call-graph evidence.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# API wiring

## Steps

1. Verify the literal route and check order against the frozen contract.
2. Follow the controller to the required service or parameterized query, preserving the success and denial paths.

## Completion checklist

- [ ] The route calls the contracted flow.
- [ ] Authorization, parameter bindings and denial behavior match the cited source.

## Stop when unsure

Example: If an interceptor denial branch cannot be traced, report the missing predicate evidence instead of allowing the request.
