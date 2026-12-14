<!--
SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
SPDX-License-Identifier: EPL-2.0
-->

# Agent images

Container build contexts and shared entry points for TF4 agents. [`build.sh`](build.sh) builds the selected agent images for the local kind runtime.

## Verifier images

| Context | Purpose |
| --- | --- |
| [`agent-verify-builder`](agent-verify-builder/Dockerfile) | Offline Maven and npm build for Spring Boot candidates. |
| [`agent-verify-builder-dotnet`](agent-verify-builder-dotnet/Dockerfile) | NuGet and npm build for ASP.NET Core candidates: .NET SDK 10.0.405 on the pinned Node base, run as UID 10001 with `libicu76`; `dotnet restore --locked-mode` and `dotnet publish` read only the configured offline feed or NuGet mirror. |
| [`agent-verify-packager`](agent-verify-packager/Dockerfile) | Layers the built application on a pinned base. It carries `base:jre` (Temurin) for Spring Boot and `base:aspnet` (`mcr.microsoft.com/dotnet/aspnet` 10.0.16-noble, linux/amd64) for ASP.NET Core. |

Build the .NET builder from the repository root with `docker build --platform linux/amd64 -f images/agent-verify-builder-dotnet/Dockerfile .`; the Dockerfile copies shared npm scripts.
