<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Execution policy

Set `TF4_EXECUTION_POLICY` on the dispatcher and worker to a JSON object.
For example:

```json
{"runtimes":["codex","validator-browser"],"limits":{"promptBytes":262144,"fileBytes":8388608,"codeBytes":134217728,"files":10000,"providerBytes":4194304,"turnTokens":600000,"runTokens":8000000,"dbConnectMs":4000,"dbStatementMs":8000,"dbPool":6,"turnSeconds":1800}}
```

Omitted limits use the fixed limits in `src/config/env.ts`; a
configuration can only lower them. Include all runtimes your playbooks use.
`salvageRetries`, `mavenRetries`, and `providerRetries` can be set to zero;
`conversionIterations` caps the number of conversion attempts, including the first.
To override the two allowed Codex model IDs, set both `models.primary` and
`models.secondary` and make the provider's defaults match. Set
`TF4_MODEL_PROVIDER` to `gateway` (default) or `azure-openai` (Codex on AKS).
The Azure response adapter checks request bytes and the selected Codex model
before acquiring a token and submitting to the configured deployment. For
HTTP 429 it uses bounded backoff and honors Azure retry headers. Delays over
one minute are passed back to the caller rather than retried inside the proxy.

Turn inputs are checked before dispatch, including rendered prompts and files
staged for the agent. Codex checks prompt, model and token limits inside the
container. Run budgets count raw tokens in receipts across restarts; an
in-flight model call can overshoot before telemetry becomes available, so
these limits are not a hard billing quota. Existing security constraints and
stricter per-operation database timeouts still apply.
