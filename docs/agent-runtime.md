<!-- Documents agent runtime. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Agent runtime: Docker containers managed by Crossplane

Every agent turn runs as a container. The engine never starts an agent process and never creates a Job: it writes the turn's input files and creates one `AgentRun` (a Crossplane v2 *namespaced composite resource*, group `tf4.transforge.io/v1alpha1`, namespace `tf4`; no claim is needed in v2). Crossplane (pipeline mode, `function-patch-and-transform`) renders a `provider-kubernetes` `Object` wrapping a `batch/v1` Job. The engine polls `status.phase` and reads the outputs.

```
engine ── AgentRun ──> Crossplane ── Object (provider-kubernetes) ──> Job ──> agent container
```

## Local cluster
`infra/kind/up.sh` (idempotent) creates kind cluster `tf4` (node image pinned by digest; host `runs/` mounted at `/tf4-runs`), installs Crossplane (Helm chart 2.4.4), `provider-kubernetes` v1.4.1, `function-patch-and-transform` v0.10.12, RBAC limited to Jobs/Pods in namespace `tf4`, then applies `infra/crossplane/{provider-config,xrd,composition}.yaml`. For model-enabled turns, `infra/kind/secret.sh` creates Secret `tf4-llm` from the environment or `.env.local`, using stdin rather than command-line values. No Secret is needed for the fake-agent or scripted browser suites. `infra/kind/down.sh` deletes the cluster. The provider polls every 3 s so `AgentRun.status` follows the Job quickly.

Behind a TLS-inspecting proxy, put the approved CA bundle in the gitignored `infra/kind/ca/corp-ca.pem` before bootstrapping. `up.sh` installs it in the node and adds it to the Crossplane pods' trust bundle, and `images/build.sh` adds it to the images. Without that file, the node and pods use their stock trust bundles.

For an isolated AKS worker, render its composition with
`node infra/aks/render-agent-workspaces.mjs <stage-image> <composition> <runs-claim> <namespace>`.
Use the same composition name for the bootstrap ConfigMap and the worker's
`TF4_AGENT_COMPOSITION`, and set `TF4_AGENT_NAMESPACE` to the rendered namespace.
The claim, bootstrap ConfigMap, and image pull Secret must exist there.

## `AgentRun` spec/status
Spec: `runtime`, `image`, `runDir` (relative to `/tf4-runs`; contains `input/`, `workspace/`, `output/`), `timeoutSeconds`, `rawTokenBudget`, `env`. Only model AgentRuns use `secretName`: Codex, embeddings, and Stagehand use the LLM configuration; Claude Code is bound to `tf4-claude`. Stagehand additionally sets `stagehandTargetImage` for its credential-free target sidecar. Patch-and-transform cannot iterate maps, so the engine writes `env` to `input/env.json` instead of rendering it into the pod. Status: `phase` (`Succeeded`/`Failed`), `startedAt`, `finishedAt`, `succeeded`, `failed`. `exitCode` is declared but not populated: a Job's status does not carry it; `output/result.json` and `receipt.json` are authoritative.

The Job: hostPath mounts (`input` read-only at `/work/input`, `workspace` and `output` writable), `activeDeadlineSeconds`, `backoffLimit: 0`, non-root uid 10001, no privilege escalation, all capabilities dropped, CPU/memory limits, `ttlSecondsAfterFinished`. Stagehand and its target sidecar share loopback, not a process namespace. The sidecar mounts only the read-only input and receives neither a Secret nor a service-account token. All browser runtimes launch target build and serve commands with an allowlisted environment.

## Container contract (every runtime image)
- Input: `/work/input/task.json` (`{kind, label, prompt, budgets}`), `/work/input/prompt.md`, `/work/input/env.json`; the working tree is `/work/workspace`.
- Output: `/work/output/result.json` (`{status: completed|failed|budget-exceeded, summary}`) and `/work/output/receipt.json` (`{runtime, model, usage: {input, cached, output}, startedAt, finishedAt}`).
- The agent enforces `RAW_TOKEN_BUDGET` itself (stop, write the receipt, exit non-zero); the engine enforces it again from the receipt.
- Secrets arrive only as environment variables from the Kubernetes Secret.
- Set `CODEX_MODEL` for synthesis and optionally `CODEX_SECONDARY_MODEL` for lighter calls. Playbook `agent.models.validation` and `agent.models.summary` accept `primary` or `secondary`; the secondary slot falls back to the primary if unset. Deterministic validator Jobs do not call either model; the validation slot applies to Stagehand advisory calls.
- Twin generation pins the approved primary and secondary models and uses the
  primary slot. Its candidate provenance binds the commit to hashes of the raw
  receipts in the generation run. A replay verifies those hashes and attributes
  validation receipts to the replay, not to the generation run.

## Images and runtimes
`images/agent-codex` (pinned node digest, `@openai/codex` 0.156.1, git; writes a per-run `CODEX_HOME` config from `CODEX_BASE_URL`/`CODEX_MODEL`/`CODEX_API_KEY`; the container is the sandbox so codex runs with its own sandbox bypassed), `images/agent-fake` (deterministic; runs an optional `input/fake-script.mjs` for tests), and `images/agent-claude` (Claude Code 2.1.337). The Claude image takes `ANTHROPIC_API_KEY` and optional `CLAUDE_MODEL` from `tf4-claude`; it reads the versioned mounts and checks raw-token usage at turn completion. It remains disabled in the drawer without credentials. `images/agent-devin` is not available. The playbook's `agent.runtime` and `agent.images` map a runtime id to an image. Build and load with `images/build.sh codex fake claude`.

For a Responses endpoint that requires a dated `api-version`, add
`CODEX_API_VERSION` (`YYYY-MM-DD` or `YYYY-MM-DD-preview`) to the
AgentRun model Secret, or omit the key if the endpoint does not require it.
Codex appends this through the provider's `query_params` table. For a
Codex-specific Responses base path, optionally set `CODEX_RESPONSES_BASE_URL`
to the prefix before `/responses`; otherwise Codex uses `CODEX_BASE_URL`.
The override leaves other runtimes' base URL unchanged. Azure OpenAI's
`/openai/v1` route does not require a dated version; Azure Foundry's
versioned project route uses `/api/projects/<project>/openai` as the base.
The AKS deployment helper reads both optional settings when creating
`tf4-llm` and preserves existing Secrets by default. To update only these
settings on the existing Secret, run `infra/aks/deploy.sh secrets` with
`TF4_ACK_RUNTIME_SECRETS=transforge4` and `TF4_UPDATE_CODEX_RESPONSES=1`.
Set `CODEX_MODEL` in the same invocation to switch to an existing deployment
alias. An unset key is preserved; an empty Responses base or API version is
removed. The model alias cannot be empty.
For Azure OpenAI v1, set `CODEX_RESPONSES_BASE_URL` to the approved
`/openai/v1` base and export an empty `CODEX_API_VERSION`. New AgentRuns
read the updated settings.

For a Responses endpoint that rejects custom/freeform tools, set
`CODEX_TOOL_MODE=function-only` in the AgentRun model Secret (`tf4-llm` by
default). The selected model must exist in the pinned CLI's bundled catalog.
This setting uses direct shell function tools rather than freeform Code Mode
or `apply_patch`. Omit it to keep the CLI's stock tool configuration.

## Tests
`npm test` runs unit tests. `TF4_KIND=1 npm test` runs the full salvage→gate→convert→validate loop with every turn executed by the fake image via Crossplane. `TF4_LIVE=1 npm test` adds a live codex-image smoke test (300k raw-token cap).
