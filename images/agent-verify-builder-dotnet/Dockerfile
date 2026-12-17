# Builds the agent verify builder container image for ASP.NET Core candidates.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM mcr.microsoft.com/dotnet/sdk:10.0.405-noble@sha256:aff8e56307cc2389d1b07d60a2d9512402361d445be6e24630e1edf89ae50bcd AS dotnet
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends libicu76 && rm -rf /var/lib/apt/lists/*
COPY images/shared/upgrade-npm.sh /tmp/upgrade-npm.sh
COPY images/agent-verify-builder/patch-npm-extractor.mjs /tmp/patch-npm-extractor.mjs
RUN bash /tmp/upgrade-npm.sh 8.1.4 && node /tmp/patch-npm-extractor.mjs \
    && rm /tmp/upgrade-npm.sh /tmp/patch-npm-extractor.mjs
COPY --from=dotnet /usr/share/dotnet /usr/share/dotnet
ENV DOTNET_ROOT=/usr/share/dotnet PATH=/usr/share/dotnet:$PATH \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1
USER 10001:10001
RUN set -eu; \
    test "$(dotnet --version)" = "10.0.405"; \
    npm --version; \
    test_dir=$(mktemp -d); \
    trap 'rm -rf "$test_dir"' EXIT; \
    export npm_config_cache="$test_dir/cache"; \
    cd "$test_dir"; \
    npm install --package-lock-only --save-exact --ignore-scripts --no-audit --no-fund typescript@5.7.3; \
    npm ci --ignore-scripts --no-audit --no-fund; \
    npm ci --offline --ignore-scripts --no-audit --no-fund; \
    test "$(node node_modules/typescript/bin/tsc --version)" = "Version 5.7.3"
