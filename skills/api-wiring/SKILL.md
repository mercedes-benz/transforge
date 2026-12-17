---
name: api-wiring
description: Trace endpoint, authorization and service behavior from source through the target call graph.
metadata:
  trigger: Use when implementing an endpoint or responding to route, dispatch or call-graph evidence.
---

<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# API wiring

## Process

1. Verify the literal route and check order against the frozen contract.
2. Follow the controller to the required service or parameterized query, preserving the success and denial paths.
3. During salvage/planning, require `foss-mapping.json` as specified by the dependency-pinning skill: each legacy library needs exactly one vetted FOSS equivalent or an explicit operator-acknowledged drop. Preserve the required behavior without reintroducing dropped libraries.
4. Freeze all external API, database and UI interfaces before starting the wave loop. Bind the waves to the approved contract digest; block dispatch if the freeze, approval or complete mapping is missing. Reapprove any material interface changes before resuming.

## Verification

- [ ] The route calls the contracted flow.
- [ ] Authorization, parameter bindings and denial behavior match the cited source.
- [ ] External API, database and UI interfaces remain identical to the approved freeze.

## Anti-Rationalization

Example: If an interceptor denial branch cannot be traced, report the missing predicate evidence instead of allowing the request.

## Red Flags

- Uncited interface changes, omitted denial paths, or mappings that skip a legacy library.
