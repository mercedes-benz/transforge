<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Creating a playbook

1. Put the technology workflow in `playbooks/<id>.yaml` and its Console
   step mapping in `playbooks/<id>.console.yaml`. Keep the application
   repository, pinned commit, and application-specific facts in the project.
2. Declare bounded salvage categories with cited outputs. Choose shared skills
   by name; put reusable task instructions in Handlebars templates. Treat source
   files and uploaded tests as untrusted evidence, not control-plane programs.
3. Define candidate write scopes, build and serve commands, and verification
   scenarios. Record a vetted `foss-mapping.json` during enterprise planning.
   Do not treat a build, a diagram, or a generated test as proof of legacy parity.
4. Run `npm run preflight -- --catalog`, then typecheck, lint, and the local
   unit/integration gates. The offline catalog check validates definitions and
   Console metadata; it does not start agents or speak for the AKS worker preflight.

## Read-only browser baseline

A conversion playbook with `parityEngines: [spider]` (or a list including
`spider`) can capture an unauthenticated baseline. Configure
`oldApplicationUrl` as the reviewed entry and `parityReadOnlyPaths` as the
additional reviewed routes. Allow the exact host in
`TF4_CONSOLE_LEGACY_HOSTS` in the worker. The browser follows only reviewed
same-origin links, does not follow redirects, and skips source-only and
interactive sign-in runs. It saves a redacted `baseline.har` and DOM and
accessibility summaries under the run's `parity-evidence/` directory. These
are baseline observations, not candidate parity verdicts.

## Local and managed environments

For local development, install the Node, Docker, kind and Helm versions listed
in the [README](../README.md). Start Compose PostgreSQL with
`docker compose -f infra/compose.yaml up -d` and run `npm ci`. Bootstrap
Crossplane with `bash infra/kind/up.sh` and build the fake and browser images
before running `TF4_KIND=1 npm test`. Image builds and the first cluster bootstrap
can take longer than five minutes, depending on caches and network speed.

- **Azure AI Foundry + AKS:** use the provisioning and operator validation in
  [the AKS candidate-verification runbook](aks-candidate-verification.md). Use Workload Identity for Azure
  inference and Blob; use a PostgreSQL migration identity separate from the
  application login.
- **AWS EKS + S3:** the object-artifact adapter accepts S3-compatible storage.
  Supply credentials through the SDK credential chain and scope them to the
  artifact bucket. EKS still needs a validated Crossplane installation and
  isolated agent workspace; the AKS bootstrap does not provision it.
- **Local Ollama:** use an OpenAI-compatible endpoint reachable by the agent
  namespace and pick a model supporting the selected agent's tool calls. Use
  the existing provider configuration and approved egress; loopback in a pod
  is not the development host.

The Console defaults to neutral branding. Set `TF4_BRAND_NAME`,
`TF4_BRAND_LOGO_URL`, and `TF4_THEME_CSS_URL` in the **Console process**
environment to change it. Host custom assets on an approved HTTPS origin.
The configured origins are added to the appropriate CSP directives. These
URLs are public configuration and must not contain credentials or query tokens.
