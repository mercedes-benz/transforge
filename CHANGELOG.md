<!-- Tracks notable changes to TransForge. -->
<!-- SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited -->
<!-- SPDX-License-Identifier: EPL-2.0 -->
# Changelog

Notable changes are documented here, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Console authentication via confidential OpenID Connect with PKCE and entitlement mapping.
- Per-run POSIX AgentRun workspaces with run-scoped artifact transfer.
- External project definitions and a history-free, reference-checked publication export.
- Optional AKS verifier that publishes candidate images by registry digest.
- Twin Current and Target architecture diagrams with editable Draw.io, local SVG previews, and opt-in presentation diagrams from verified model selections.
- Optional seven-step twin workflow with source and domain analysis, visible implementation plans, and bounded candidate repair from failed deployment and parity checks.

### Changed

- Build the Console and worker runtime without the npm CLI.
- Publish first-party source under EPL-2.0 with REUSE metadata and third-party notices.
- Schedule AKS AgentRuns on the dedicated agent node pool.
- Supply generation AgentRuns with an offline npm dependency catalog.

### Fixed

- Return a clear error when the Console cannot read a static asset, rather than
  returning successful response headers.

### Security

- Refresh the Go dependencies used to build the runtime's kubectl binary.

- Run AgentRun containers with read-only root filesystems and writable scratch
  mounts, and deny workload access to the cloud metadata endpoint.
- Support signature verification for Kubernetes workloads and block unsigned images
  when admission enforcement is enabled.
- Gate the runtime image on Critical findings, fixable High findings, High findings
  outside Debian packages, and secrets. Report unfixed Debian High findings separately.
