<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Playbooks

YAML playbooks describe technology-specific stages, prompts, validation scenarios, and budgets. Keep project-specific facts in [`projects/`](../projects/).

## Java Struts to Spring Boot and React: launch readiness

Before launching a project with [`java-struts-to-spring-react`](java-struts-to-spring-react.yaml):

1. Pin the approved Spring Boot BOM and any dependency overrides in the project configuration. Build a representative JAR from checksum-verified Maven Central dependencies and apply the same CVE gate as candidate verification.
2. Record the source bundle's commit and SHA-256. Record the reviewed dependency manifest and offline cache archive SHA-256. Mount source and caches read-only; prove Maven packaging and any required npm install with verifier egress denied. Repeat for new dependency sets: a cache proof does not cover a future generated POM or lockfile.
3. On AKS, verify the signed, digest-pinned Codex, browser controller, noVNC, and verifier images required by the chosen modes. Prove pulls in a fresh verifier namespace and keep candidate publication credentials separate and scoped. See [AKS candidate verification](../docs/aks-candidate-verification.md).
4. Check Console SSO before launch. For convert now / parity later, choose Source-only and Interactive noVNC Login, retain all static checks, and keep live replay off. Stop at the human approval gates; a successful conversion is not evidence of parity or approval to promote.

For AKS Legacy Sign-In, configure `TF4_AKS_IMAGE_CONTROLLER_BROWSER` and `TF4_AKS_IMAGE_VNC` with the respective `transforge4/agent-controller-browser` and `transforge4/agent-vnc` ACR digests. Apply the reviewed AgentRun XRD before submitting a server-side dry run with these references. The XRD accepts the kind-local tags for local runs; Kyverno still verifies the signatures of AKS pod images.

## .NET Framework playbooks: launch readiness

[`dotnet-to-spring-boot-react`](dotnet-to-spring-boot-react.yaml) (Java 21, Spring Boot) and [`dotnet-to-aspnet-core-react`](dotnet-to-aspnet-core-react.yaml) (.NET 10, ASP.NET Core) share the .NET Framework 4.8 inventory adapter (`legacyInventory: dotnet`). Console stack detection recommends the Spring Boot playbook and lists the ASP.NET Core one as an alternative.

1. **Complete checkout.** Initialize every git submodule before launch. The adapter reads `.gitmodules` and records `missing-submodule` (blocking) for each path without a checkout; planning then reports `complete-source-checkout` as a missing input. Other findings (`missing-project`, hard-coded secrets, disabled TLS validation, weak TLS protocols, missing `[Authorize]`, debug compilation, custom errors off) are written to `inventory/discovery-diagnostics.json` and counted in `inventory-coverage.json` under `discovery`. Diagnostics never contain secret values.
2. **Operator review.** Review `inventory/discovery-diagnostics.json`, map libraries (`*.libraries.yaml`) and assign unclaimed files to tracks before approving the plan.
3. **Verifier images.** Spring Boot targets use the Maven builder; ASP.NET Core targets additionally need the .NET builder (`TF4_VERIFY_DOTNET_BUILDER_IMAGE`) and the packager image that carries `base:aspnet`. See [`images/README.md`](../images/README.md).
4. **NuGet offline feed.** Provide `TF4_VERIFY_NUGET_OFFLINE_CACHE` (or `TF4_VERIFY_NUGET_MIRROR`). The candidate must commit `backend/Backend.csproj` (`net10.0`, assembly `Conversion.Backend`) and `backend/packages.lock.json`; restore runs with `--locked-mode`. Migrations live in `backend/db/migration`; the application receives its database password in `DATASOURCE_PASSWORD` and its connection string in `ConnectionStrings__Default`.
5. **Verification.** The frozen entry-point contract records the backend. ASP.NET Core runs gate on `csharp-call-graph` (routed `[ApiController]` handler reaching Npgsql data access) instead of `java-call-graph`; Spring Boot runs are unchanged.
