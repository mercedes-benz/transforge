# Builds the agent codex container image.
# SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
# SPDX-License-Identifier: EPL-2.0
FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS dependencies
RUN npm install --prefix /deps --no-audit --no-fund @openai/codex@0.174.0 \
    && vendor=$(echo /deps/node_modules/@openai/codex-linux-*/vendor/*) \
    && install -D "$vendor/bin/codex" /out/codex \
    && install -D "$vendor/bin/codex-code-mode-host" /out/codex-code-mode-host \
    && install -D "$vendor/codex-path/rg" /out/rg
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
# Corporate TLS-inspecting proxies: images/ca/corp-ca.pem (gitignored, from infra/kind/corp-ca.sh) is trusted when present.
COPY images/ca/ /usr/local/share/ca-certificates/
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates git libstdc++6 && update-ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
COPY --from=dependencies /usr/local/bin/node /out/codex /out/codex-code-mode-host /out/rg /usr/local/bin/
WORKDIR /opt/agent
COPY images/shared/contract.mjs images/shared/context-manifest.mjs images/shared/codex.mjs images/shared/codex-telemetry.mjs ./
COPY images/shared/azure-responses.mjs images/shared/azure-token.mjs ./
COPY --from=dependencies /app/node_modules /node_modules
COPY src/config/env.ts /src/config/
USER 10001:10001
ENV HOME=/tmp
ENTRYPOINT ["node", "/opt/agent/codex.mjs"]
