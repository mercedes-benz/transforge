<!-- Documents the project. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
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

Use Node.js 22.23.5 (the CI version), npm, and Docker with Compose.
The standard checks run locally without Azure or model credentials:

```bash
docker compose -f infra/compose.yaml up -d      # Postgres 16 on 127.0.0.1:54329
npm ci
npm run typecheck && npm run lint && npm test
```

Install kind v0.33.0, kubectl, and Helm to exercise the Crossplane AgentRun
API with the fake agent. Older kind releases may not load images into the
pinned node because they do not support its containerd config version.
This integration test does not use model credentials:

```bash
bash infra/kind/up.sh
bash images/build.sh codex fake validator-browser controller-browser vnc
TF4_KIND=1 npm test
```

Use `npm run preflight -- --catalog` for an offline playbook configuration check.
See [creating a playbook](docs/creating-a-playbook.md) for how to add a migration,
configure Console branding, and choose local or managed services.

For a sample conversion with a real model, configure the local credentials
before creating the runtime Secret:

```bash
cp .env.local.example .env.local                # CODEX_API_KEY, CODEX_BASE_URL, CODEX_MODEL (never committed)
# Edit .env.local with your model provider settings.
bash infra/kind/secret.sh                       # K8s Secret tf4-llm from .env.local
# Set TF4_DATABASE_URL to the connection URL for your local Compose database.
npx tf4 run projects/pop.yaml --playbook projects/playbooks/apple2-6502-html5.yaml
```

Use `npx tf4 status RUN_ID` and, after reviewing the assets, `npx tf4 approve
RUN_ID assets --by operator --reason "Reviewed the asset evidence"`.
Replace `RUN_ID` with the ID returned by the run. Set `TF4_LIVE=1` only when
you intend to run tests against a real model provider.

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

See the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

TransForge 4 is licensed under the [Eclipse Public License 2.0](LICENSE).
See [Third-party notices](THIRD-PARTY-NOTICES.md) for the installed root npm
dependency notices.

## Provider Information

Provider: Mercedes-Benz Research and Development India Private Limited.
See the [provider imprint](https://www.mbrdi.co.in/#/contact-us) and
[maintainer contact information](MAINTAINERS.md).

## Notice

Source code has been tested solely for our own use cases, which might differ from yours.
