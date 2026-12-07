<!-- Documents the project. -->
<!-- SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# TransForge 4

[![License: EPL-2.0](https://img.shields.io/badge/license-EPL--2.0-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-green.svg)](https://nodejs.org/)

A minimal **salvage → convert → validate** loop. An agent (Codex CLI) decodes assets and rules from a pinned legacy source into cited JSON, an independent deterministic check verifies every citation and PNG, the owner approves the assets, then slices are converted in the target repo and validated in a real browser.

## Features

- Reproducible source snapshots, cited evidence, and explicit owner gates.
- Durable workflows backed by Postgres and DBOS Transact.
- Crossplane-managed agents and independent browser validation.
- External project definitions through `TF4_PROJECTS_DIR`, separate from the reusable core.

## Layering rule
- **Core (`src/`)**: generic mechanics only. No game, language or project names.
- **Playbook (`playbooks/*.yaml`)**: technology knowledge: salvage categories (kind, prompt, output), convert slices, validation scenarios, loop and budgets.
- **Project data (`projects/*.yaml`)**: project facts: source repo + pinned commit, target repo, per-category source file lists, asset policy and its approval.

## ESB: DBOS Transact
The run is one durable DBOS workflow; every stage is a journaled step and owner gates use `send`/`recv`. We chose DBOS because it is a library (no orchestration cluster), steps survive crashes and resume without re-running finished work, and its only dependency is Postgres. The engine uses the `Esb` interface in `src/esb/`, so another engine could be swapped in.

## Agent runtime
Agents run only as Docker containers managed by Crossplane on a local kind cluster (`docs/agent-runtime.md`). `tf4 run` refuses to start without the `kind-tf4` context and the AgentRun API.

## Quick start

Use Node.js 22 or newer, npm, Docker with Compose, kind, and kubectl. Run
`TF4_KIND=1 npm test` to exercise the fake-agent integration without model
credentials. The sample conversion below uses the configured model agent.

```bash
docker compose -f infra/compose.yaml up -d      # Postgres 16 on 127.0.0.1:54329
bash infra/kind/up.sh                           # kind + Crossplane + AgentRun API
bash images/build.sh codex fake                 # agent runtime images, loaded into kind
npm ci
npm run typecheck && npm run lint && npm test
cp .env.local.example .env.local                # CODEX_API_KEY, CODEX_BASE_URL, CODEX_MODEL (never committed)
bash infra/kind/secret.sh                       # K8s Secret tf4-llm from .env.local
npx tf4 run projects/pop.yaml --playbook playbooks/apple2-6502-html5.yaml [--only salvage:gameplay] [--run-budget 2000000]
npx tf4 status <runId>
npx tf4 approve <runId> assets --by <name> --reason <text>
TF4_LIVE=1 npm test                              # also runs the real-LLM smoke test
```
Artifacts land in `runs/<id>/` (salvaged data, `contact-sheet.html`, validation screenshots, per-turn token receipts, a per-run `codex-home`).

The runtime image scan in CI blocks all Critical findings and all High findings
with a fix. Only High findings in Debian packages without a published fix are
report-only; High findings in other components and secret findings still block.

## Documentation

- [Agent runtime](docs/agent-runtime.md)
- [Console](docs/console.md)
- [Terraform validation](infra/terraform/README.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
For private vulnerability reporting, see [SECURITY.md](SECURITY.md).

## Code of Conduct

See the [Code of Conduct](https://github.com/mercedes-benz/.github/blob/main/CODE_OF_CONDUCT.md).

## License

TransForge 4 is licensed under the [Eclipse Public License 2.0](LICENSE).
See [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for dependency license information.

## Provider Information

Provider: Mercedes-Benz Research and Development India Private Limited.
See the [provider imprint](https://www.mbrdi.co.in/#/contact-us) and
[maintainer contact information](PROVIDER_INFORMATION.md#maintainer-contact).

## Notice

Source code has been tested solely for our own use cases, which might differ from yours.
